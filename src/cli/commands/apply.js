import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Executor } from '../../infra/executor.js';
import { loadMetadata, saveMetadata } from '../../core/metadata.js';
import { resolveRemotePath } from '../../core/paths.js';
import * as path from 'path';

export const applyCommand = new Command('apply')
    .description('Execute an import plan')
    .argument('<planFile>', 'JSON plan file')
    .option('--apply', 'Actually execute commands (default is dry-run)', false)
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .option('--clean-metadata', 'Force clean metadata for all imported files (useful for WhatsApp)', false)
    .option('--force', 'Overwrite existing files if destination exists (dangerous)', false)
    .action(async (planFile, options) => {
        const parentOpts = applyCommand.parent?.opts();
        const nasRoot = parentOpts?.root || '';

        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
            agent: parentOpts?.agent,
        };

        if (!config.host || !config.username) {
            console.error('Error: SSH host/user required.');
            process.exit(1);
        }

        const isDryRun = !options.apply;
        if (isDryRun) {
            console.log('DRY-RUN MODE. Pass --apply to execute.');
        } else {
            console.warn('WARNING: EXECUTION MODE. Changes will be made to NAS.');
            await new Promise(resolve => setTimeout(resolve, 2000));
        }

        try {
            const plans = JSON.parse(await fs.readFile(planFile, 'utf-8'));

            console.log(`Connecting to ${config.host}...`);
            const ssh = new SSHClient();
            await ssh.connect(config);

            const libraryPath = parentOpts?.library || 'library';
            const duplicatesPath = parentOpts?.duplicates || 'duplicates';
            const rejectedPath = parentOpts?.rejected || 'rejected';

            // Improved path resolution to avoid duplication
            const getRemotePath = (p) => resolveRemotePath(p, nasRoot, config.username);

            const libraryRoot = getRemotePath(libraryPath);
            const duplicatesRoot = getRemotePath(duplicatesPath);
            const rejectedRoot = getRemotePath(rejectedPath);

            // Compute metadata path on NAS if not provided
            let metadataPath = getRemotePath(options.meta);
            console.log(`Using remote metadata path: ${metadataPath}`);

            const metadata = await loadMetadata(metadataPath, ssh);
            const executor = new Executor(ssh, isDryRun);
            // Pre-calculate destinations and group by directory
            const operationsByDir = new Map();
            const totalActions = plans.length;
            let currentAction = 0;
            const BATCH_SIZE = 5; // Concurrency limit

            for (const plan of plans) {
                let dest = null;
                const asset = plan.asset;
                const srcPath = asset.sourcePath || asset.path;

                if (plan.action === 'IMPORT') {
                    if (plan.targetPath) dest = path.posix.join(libraryRoot, plan.targetPath);
                } else if (plan.action === 'DUPLICATE') {
                    if (plan.targetPath) dest = path.posix.join(duplicatesRoot, plan.targetPath);
                } else if (plan.action === 'REJECT') {
                    dest = path.posix.join(rejectedRoot, plan.targetPath || path.basename(srcPath));
                }

                if (dest) {
                    const dir = path.dirname(dest);
                    if (!operationsByDir.has(dir)) operationsByDir.set(dir, []);
                    operationsByDir.get(dir).push({ plan, dest, srcPath });
                } else if (plan.action === 'REPLACE') {
                    // Keep sequential or handle separately? Just log for now as before.
                    console.log(`REPLACE: ${srcPath} (Not fully implemented yet)`);
                }
            }

            // Execute groups
            for (const [dir, ops] of operationsByDir) {
                // 1. Ensure directory exists once per group
                await executor.ensureDir(dir);

                // 2. Execute in batches to control CPU/Network saturation
                for (let i = 0; i < ops.length; i += BATCH_SIZE) {
                    const batch = ops.slice(i, i + BATCH_SIZE);

                    await Promise.all(batch.map(async (op) => {
                        currentAction++;
                        const { plan, dest, srcPath } = op;
                        const asset = plan.asset;

                        const percent = Math.round((currentAction / totalActions) * 100);
                        const progressPrefix = `[${currentAction}/${totalActions}] (${percent}%)`;

                        console.log(`${progressPrefix} ${plan.action}: ${srcPath} -> ${dest}`);


                        // Move file (skipping mkdir since we did it for the group)
                        // Safety: Check if file exists unless --force is used
                        try {
                            await executor.moveFile(srcPath, dest, true, options.force);
                        } catch (moveErr) {
                            if (moveErr.message.includes('Destination exists')) {
                                console.error(`❌ SKIP: ${dest} already exists. Use --force to overwrite.`);
                                // We continue to next item, do not register in metadata
                                return;
                            }
                            throw moveErr;
                        }

                        if (plan.action === 'IMPORT') {
                            // Inyectar fecha en EXIF y fijar fecha en el sistema de archivos
                            await executor.writeExifDate(dest, new Date(asset.date), options.cleanMetadata);

                            if (!isDryRun) {
                                const entry = {
                                    hash: asset.hash,
                                    finalPath: plan.targetPath,
                                    importedAt: new Date(),
                                    capturedAt: new Date(asset.date),
                                    source: asset.device
                                };
                                metadata.hashes[asset.hash] = entry;
                                metadata.imported.push(entry);
                            }
                        }
                    }));
                }
            }

            if (!isDryRun) {
                await saveMetadata(metadataPath, metadata, ssh);
                console.log('Metadata saved to NAS.');
            }

            await ssh.disconnect();

        } catch (err) {
            console.error('Apply failed:', err.message);
            process.exit(1);
        }
    });