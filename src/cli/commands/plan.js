import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Hasher } from '../../infra/hasher.js';
import { MetadataManager } from '../../core/metadata-manager.js';
import { LibraryController } from '../../core/library.js';
import { resolveRemotePath } from '../../core/paths.js';

export const planCommand = new Command('plan')
    .description('Generate an import plan from a scan result')
    .argument('<scanFile>', 'JSON scan result file')
    .requiredOption('-o, --output <file>', 'Output JSON plan file')
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .action(async (scanFile, options) => {
        const parentOpts = planCommand.parent?.opts();
        const nasRoot = parentOpts?.root || '';

        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
            agent: parentOpts?.agent,
        };

        // We need SSH for hashing
        if (!config.host || !config.username) {
            console.error('Error: SSH host/user required for planning (hashing).');
            process.exit(1);
        }

        try {
            const assets = JSON.parse(await fs.readFile(scanFile, 'utf-8'));
            // Re-hydrate dates
            for (const asset of assets) {
                if (asset.date) asset.date = new Date(asset.date);
            }

            console.log(`Connecting to ${config.host} for hashing and metadata...`);
            const ssh = new SSHClient();
            await ssh.connect(config);

            // Improved path resolution to avoid duplication
            const getRemotePath = (p) => resolveRemotePath(p, nasRoot, config.username);

            // Compute metadata path on NAS if not provided
            let metadataPath = options.meta;
            if (metadataPath === 'metadata') {
                metadataPath = getRemotePath('metadata');
                console.log(`Using remote metadata path: ${metadataPath}`);
            }

            const metadataManager = new MetadataManager(metadataPath, ssh);
            await metadataManager.load();

            // Adapter for LibraryController which expects raw metadata object { hashes, imported }
            // Ideally we refactor LibraryController too, but for now:
            const metadataCompat = {
                hashes: metadataManager.hashes,
                imported: metadataManager.imported
            };
            const library = new LibraryController(metadataCompat);

            console.log(`Loaded metadata from ${metadataPath}. Initializing plan...`);

            console.log(`Loaded ${assets.length} assets.`);
            const hasher = new Hasher(ssh);

            const plans = [];

            // Batch hashing? The Hasher class has hashFiles but let's see. 
            // For simplicity, let's just loop for now or use the batch if implemented.
            // The Hasher.hashFiles takes a list of paths.

            // We need sourcePaths
            const pathsToHash = assets.map(a => a.sourcePath || a.path);

            // Optimization: Filter out assets that we can clearly skip? 
            // No, we need hash for everything to detect duplicates.

            console.log('Calculating hashes...');
            const globalMap = await hasher.hashFiles(pathsToHash, (current, total) => {
                const percent = Math.round((current / total) * 100);
                process.stdout.write(`\rHashing: [${current}/${total}] (${percent}%)`);
            });
            process.stdout.write('\n');

            await ssh.disconnect();

            console.log('Generating plan...');
            for (const asset of assets) {
                const fullPath = asset.sourcePath || asset.path;
                const hash = globalMap.get(fullPath);

                if (!hash) {
                    console.warn(`Warning: Could not hash ${fullPath}, skipping.`);
                    continue;
                }

                asset.hash = hash;

                // Sync with metadata if available
                // We used to overwrite blindly:
                // if (metaEntry && metaEntry.capturedAt) { asset.date = new Date(metaEntry.capturedAt); ... }
                // But this causes issues if the metadata cache is stale/incorrect (e.g. from a previous buggy run)
                // and the fresh scan is correct.
                //
                // Strategy: Only use metadata if we strictly need it (e.g. device) or if scan date is missing.
                const metaEntry = metadataManager.getAsset(hash);
                if (metaEntry) {
                    // Try to get device from metadata if scan didn't find a good one
                    const isBadDevice = !asset.device ||
                        asset.device === 'unknown' ||
                        asset.device === '12' ||
                        /^\d{1,4}$/.test(asset.device); // '01', '2008'

                    if (isBadDevice && metaEntry.source) {
                        asset.device = metaEntry.source;
                    }

                    // Date Resolution Strategy:
                    // 1. Scan (filename): Strongest signal for date if available (e.g. IMG_2013...)
                    // 2. Metadata: Good signal if it came from EXIF (capturedAt)
                    // 3. Scan (stat): Weakest signal (might be upload time, not capture time)

                    if (asset.dateSource === 'filename') {
                        // Keep scan date, it's strong.
                        console.log(`[Plan] Using FILENAME date for ${asset.filename}: ${asset.date.toISOString()}`);
                    } else if (metaEntry.capturedAt) {
                        // If scan date is weak (stat) or missing, prefer metadata if available
                        // (Assuming metadata has something better, e.g. real EXIF or at least older stat)
                        console.log(`[Plan] Overwriting STAT date (${asset.date.toISOString()}) with METADATA date (${metaEntry.capturedAt}) for ${asset.filename}`);
                        asset.date = new Date(metaEntry.capturedAt);
                    } else {
                        console.log(`[Plan] Using STAT date for ${asset.filename}: ${asset.date.toISOString()} (No metadata capturedAt)`);
                    }
                    // Else: keep asset.date (which is stat)
                }

                // Generate plan
                const plan = library.planImport(asset);
                plans.push(plan);

                // Mark used to prevent collisions within this batch
                if (plan.action === 'IMPORT') {
                    library.markPathAsUsed(plan.targetPath);
                    library.markHashAsUsed(hash);
                }
            }

            await fs.writeFile(options.output, JSON.stringify(plans, null, 2));
            console.log(`Plan saved to ${options.output}`);
            console.log('Summary:');
            const summary = plans.reduce((acc, p) => {
                acc[p.action] = (acc[p.action] || 0) + 1;
                return acc;
            }, {});
            console.table(summary);

        } catch (err) {
            console.error('Planning failed:', err.message);
            process.exit(1);
        }
    });