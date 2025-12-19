import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Executor } from '../../infra/executor.js';
import { loadMetadata, saveMetadata } from '../../core/metadata.js';
import * as path from 'path';

export const applyCommand = new Command('apply')
    .description('Execute an import plan')
    .argument('<planFile>', 'JSON plan file')
    .option('--apply', 'Actually execute commands (default is dry-run)', false)
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .action(async (planFile, options) => {
        const parentOpts = applyCommand.parent?.opts();
        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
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
            const metadata = await loadMetadata(options.meta);

            console.log(`Connecting to ${config.host}...`);
            const ssh = new SSHClient();
            await ssh.connect(config);

            const executor = new Executor(ssh, isDryRun);
            const libraryRoot = '/volume1/photos/library'; // TODO: Config
            const duplicatesRoot = '/volume1/photos/duplicates';
            const rejectedRoot = '/volume1/photos/rejected';

            for (const plan of plans) {
                const asset = plan.asset;
                const srcPath = asset.sourcePath || asset.path;

                if (plan.action === 'IMPORT') {
                    if (!plan.targetPath) continue;
                    const dest = path.posix.join(libraryRoot, plan.targetPath);

                    console.log(`IMPORT: ${srcPath} -> ${dest}`);
                    await executor.moveFile(srcPath, dest);

                    if (!isDryRun) {
                        const entry = {
                            hash: asset.hash,
                            finalPath: plan.targetPath,
                            importedAt: new Date(),
                            source: asset.device
                        };
                        metadata.hashes[asset.hash] = entry;
                        metadata.imported.push(entry);
                    }

                } else if (plan.action === 'DUPLICATE') {
                    if (!plan.targetPath) continue;
                    const dest = path.posix.join(duplicatesRoot, plan.targetPath);
                    console.log(`DUPLICATE: ${srcPath} -> ${dest}`);
                    await executor.moveFile(srcPath, dest);

                } else if (plan.action === 'REPLACE') {
                    // Logic for replace?
                    // Move old to rejected
                    // Move new to library
                    // Update metadata
                    // Pending implementation of explicit Replace in LibraryController
                    console.log(`REPLACE: ${srcPath} (Not fully implemented yet)`);
                } else if (plan.action === 'REJECT') {
                    const dest = path.posix.join(rejectedRoot, plan.targetPath || path.basename(srcPath));
                    console.log(`REJECT: ${srcPath} -> ${dest}`);
                    await executor.moveFile(srcPath, dest);
                }
            }

            if (!isDryRun) {
                await saveMetadata(options.meta, metadata);
                console.log('Metadata saved.');
            }

            await ssh.disconnect();

        } catch (err) {
            console.error('Apply failed:', err.message);
            process.exit(1);
        }
    });