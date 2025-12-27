import { Command } from 'commander';
import { SSHClient } from '../../infra/ssh.js';
import { Scanner } from '../../infra/scanner.js';
import { Hasher } from '../../infra/hasher.js';
import { loadMetadata, saveMetadata } from '../../core/metadata.js';
import { resolveRemotePath } from '../../core/paths.js';
import * as path from 'path';

export const indexCommand = new Command('index')
    .description('Index NAS library and inbox to populate metadata')
    .argument('[remotePath]', 'Path to existing library on NAS')
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .option('--rebuild', 'Rebuild the index from scratch (ignores existing metadata)')
    .action(async (remotePathArg, options) => {
        const parentOpts = indexCommand.parent?.opts();
        const rebuild = options.rebuild;

        if (rebuild) {
            const { createInterface } = await import('readline');
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            const answer = await new Promise(resolve => {
                rl.question('⚠️  WARNING: --rebuild will DELETE all existing metadata and start fresh. Are you sure? (y/N) ', resolve);
            });
            rl.close();
            if (answer.toLowerCase() !== 'y') {
                console.log('Aborted.');
                process.exit(0);
            }
        }

        const nasRoot = parentOpts?.root || '';
        const inboxPath = parentOpts?.inbox || 'inbox';
        const libraryPath = parentOpts?.library || 'library';

        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
            agent: parentOpts?.agent,
        };

        if (!config.host || !config.username) {
            console.error('Error: SSH host and username are required.');
            process.exit(1);
        }

        console.log(`Connecting to ${config.host}...`);
        const ssh = new SSHClient();

        try {
            await ssh.connect(config);

            // Improved path resolution to avoid duplication
            const getRemotePath = (p) => resolveRemotePath(p, nasRoot, config.username);

            const libraryRemote = getRemotePath(libraryPath);
            const inboxRemote = getRemotePath(inboxPath);
            let metadataPath = getRemotePath(options.meta);
            console.log(`Using remote metadata path: ${metadataPath}`);

            // Move metadata loading HERE to fail early if path is wrong and to sync before hashing
            console.log('Synchronizing metadata...');
            let metadata = await loadMetadata(metadataPath, ssh);

            if (rebuild) {
                console.log('⚠️  Rebuild mode enabled: Clearing existing index and starting fresh.');
                metadata.hashes = {};
                metadata.imported = [];
            }

            const scanTargets = [];
            if (remotePathArg) {
                scanTargets.push({ path: getRemotePath(remotePathArg), type: 'custom' });
            } else {
                scanTargets.push({ path: libraryRemote, type: 'library' });
                scanTargets.push({ path: inboxRemote, type: 'inbox' });
            }

            const scanner = new Scanner(ssh);
            let allAssets = [];

            for (const target of scanTargets) {
                console.log(`Scanning ${target.type}: ${target.path}...`);
                try {
                    const assets = await scanner.scanDirectory(target.path, path.posix.basename(target.path));
                    // Tag them so we know where they came from
                    assets.forEach(a => a._catalogType = target.type);
                    allAssets = allAssets.concat(assets);
                } catch (e) {
                    const msg = e.message.includes('Directory not found')
                        ? `Directory not found: ${target.path}`
                        : e.message;
                    console.warn(`Warning: Could not scan ${target.type} (${target.path}): ${msg}`);
                }
            }

            if (allAssets.length === 0) {
                console.log('No files found to index.');
                if (rebuild) {
                    await saveMetadata(metadataPath, metadata, ssh);
                    console.log('Index cleared successfully.');
                }
                return;
            }

            console.log(`Total found: ${allAssets.length} files. Hashing...`);

            // 2. Hash
            const hasher = new Hasher(ssh);
            const pathsToHash = allAssets.map(a => a.sourcePath || a.path);
            const globalMap = await hasher.hashFiles(pathsToHash, (current, total) => {
                const percent = Math.round((current / total) * 100);
                process.stdout.write(`\rHashing: [${current}/${total}] (${percent}%)`);
            });
            process.stdout.write('\n');

            // 3. Update Metadata & Enrich with EXIF
            console.log('Updating metadata database and enriching with EXIF...');
            const CONCURRENCY = 10;
            let currentMeta = 0;
            let newItems = 0;
            let enrichedItems = 0;
            let skippedItems = 0;

            const toKebabCase = (str) => {
                if (!str) return 'unknown';
                return str
                    .trim()
                    .replace(/([a-z])([A-Z])/g, '$1-$2')
                    .replace(/[\s_]+/g, '-')
                    .replace(/[^\w-]/g, '')
                    .toLowerCase()
                    .replace(/-+$/, '')
                    .replace(/^-+/, '');
            };

            const extractExifRemote = async (fullPath) => {
                const result = { model: null, date: null };
                try {
                    // Extraer Modelo
                    const outModel = await ssh.exec(`exiv2 -pt "${fullPath}" | grep "Exif.Image.Model"`).catch(() => '');
                    const partsM = outModel.trim().split(/\s{2,}/);
                    if (partsM.length >= 4) result.model = toKebabCase(partsM[3]);

                    // Extraer Fecha Original: Exif.Photo.DateTimeOriginal
                    const outDate = await ssh.exec(`exiv2 -pt "${fullPath}" | grep "Exif.Photo.DateTimeOriginal"`).catch(() => '');
                    const partsD = outDate.trim().split(/\s{2,}/);
                    if (partsD.length >= 4) {
                        try {
                            const d = partsD[3].trim().split(' ');
                            const dateParts = d[0].split(':');
                            const timeParts = d[1].split(':');
                            result.date = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], timeParts[0], timeParts[1], timeParts[2]);
                        } catch (e) { /* invalid date format */ }
                    }
                } catch (e) { /* ignore */ }
                return result;
            };

            // Process in batches for performance
            for (let i = 0; i < allAssets.length; i += CONCURRENCY) {
                const batch = allAssets.slice(i, i + CONCURRENCY);
                await Promise.all(batch.map(async (asset) => {
                    const fullPath = asset.sourcePath || asset.path;
                    const hash = globalMap.get(fullPath);
                    if (!hash) return;

                    let entry = metadata.hashes[hash];
                    const isNew = !entry;

                    // Necesita enriquecimiento si es nuevo O si el source actual es genérico/sucio
                    const isMessy = entry && (
                        entry.source === 'inbox' ||
                        entry.source === 'catalog' ||
                        entry.source.includes('exif') ||
                        entry.source.length > 30 ||
                        /^\d{1,4}$/.test(entry.source) || // numbers (years, months)
                        !entry.capturedAt // Also messy if it has no captured date
                    );

                    if (isNew || isMessy) {
                        const ext = path.extname(fullPath).toLowerCase();
                        if (['.jpg', '.jpeg', '.png', '.heic', '.heif'].includes(ext)) {
                            const realExif = await extractExifRemote(fullPath);
                            if (realExif.model && realExif.model !== 'unknown') {
                                asset.device = realExif.model;
                                if (entry && entry.source !== realExif.model) enrichedItems++;
                            }
                            if (realExif.date) {
                                asset.date = realExif.date;
                            }
                        }

                        if (isNew) {
                            entry = {
                                hash: hash,
                                finalPath: asset.path,
                                importedAt: new Date(),
                                capturedAt: asset.date,
                                source: asset.device
                            };
                            metadata.hashes[hash] = entry;
                            if (asset._catalogType === 'library') {
                                metadata.imported.push(entry);
                            }
                            newItems++;
                        } else if (isMessy) {
                            if (asset.device !== entry.source) entry.source = asset.device;
                            entry.capturedAt = asset.date;
                        }
                    } else {
                        skippedItems++;
                    }

                    currentMeta++;
                    if (currentMeta % 100 === 0 || currentMeta === allAssets.length) {
                        const percent = Math.round((currentMeta / allAssets.length) * 100);
                        process.stdout.write(`\rProcessing & Enriching: [${currentMeta}/${allAssets.length}] (${percent}%)`);
                    }
                }));
            }
            process.stdout.write('\n');

            // 4. Save
            await saveMetadata(metadataPath, metadata, ssh);
            console.log(`Indexing complete. Metadata saved to ${metadataPath}`);
            console.log(`New items indexed: ${newItems}`);
            console.log(`Items enriched (EXIF/Date fix): ${enrichedItems}`);
            console.log(`Skipped (already correct): ${skippedItems}`);

        } catch (err) {
            console.error('Indexing failed:', err.message);
            process.exit(1);
        } finally {
            await ssh.disconnect();
        }
    });
