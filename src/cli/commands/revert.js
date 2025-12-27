import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Executor } from '../../infra/executor.js';
import { loadMetadata, saveMetadata } from '../../core/metadata.js';
import { resolveRemotePath } from '../../core/paths.js';
import * as path from 'path';

export const revertCommand = new Command('revert')
    .description('Revert an import made with apply and move files back to original paths')
    .argument('<planFile>', 'JSON plan file used in the original apply')
    .option('--apply', 'Actually execute the revert (default is dry-run)', false)
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .action(async (planFile, options) => {
        const parentOpts = revertCommand.parent?.opts();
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
            console.log('DRY-RUN MODE. Pass --apply to execute revert.');
        } else {
            console.warn('WARNING: REVERT MODE. Files will be moved back to original locations.');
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

            const getRemotePath = (p) => resolveRemotePath(p, nasRoot, config.username);

            const libraryRoot = getRemotePath(libraryPath);
            const duplicatesRoot = getRemotePath(duplicatesPath);
            const rejectedRoot = getRemotePath(rejectedPath);

            let metadataPath = getRemotePath(options.meta);
            console.log(`Using remote metadata path: ${metadataPath}`);

            const metadata = await loadMetadata(metadataPath, ssh);
            const executor = new Executor(ssh, isDryRun);

            // Pre-calculate destinations and group by directory
            const operationsByDir = new Map();
            let currentAction = 0;
            const totalActions = plans.length;
            const BATCH_SIZE = 5;

            for (const plan of plans) {
                const asset = plan.asset;
                const originalSrcPath = asset.sourcePath || asset.path;
                let currentPath = '';

                if (plan.action === 'IMPORT') {
                    if (plan.targetPath) currentPath = path.posix.join(libraryRoot, plan.targetPath);
                } else if (plan.action === 'DUPLICATE') {
                    if (plan.targetPath) currentPath = path.posix.join(duplicatesRoot, plan.targetPath);
                } else if (plan.action === 'REJECT') {
                    currentPath = path.posix.join(rejectedRoot, plan.targetPath || path.basename(originalSrcPath));
                }

                if (currentPath) {
                    const dir = path.dirname(originalSrcPath);
                    if (!operationsByDir.has(dir)) operationsByDir.set(dir, []);
                    operationsByDir.get(dir).push({ plan, currentPath, originalSrcPath });
                }
            }

            // Execute groups
            for (const [dir, ops] of operationsByDir) {
                // Ensure directory
                await executor.ensureDir(dir);

                // Execute batches
                for (let i = 0; i < ops.length; i += BATCH_SIZE) {
                    const batch = ops.slice(i, i + BATCH_SIZE);

                    await Promise.all(batch.map(async (op) => {
                        currentAction++;
                        const { plan, currentPath, originalSrcPath } = op;
                        const asset = plan.asset;

                        const percent = Math.round((currentAction / totalActions) * 100);
                        const progressPrefix = `[${currentAction}/${totalActions}] (${percent}%)`;

                        console.log(`${progressPrefix} REVERT ${plan.action}: ${currentPath} -> ${originalSrcPath}`);

                        try {
                            await executor.moveFile(currentPath, originalSrcPath, true);

                            if (!isDryRun && plan.action === 'IMPORT') {
                                // Remove from metadata
                                if (metadata.hashes[asset.hash]) {
                                    delete metadata.hashes[asset.hash];
                                }
                                metadata.imported = metadata.imported.filter(item => item.hash !== asset.hash);
                            }
                        } catch (err) {
                            console.error(`Failed to revert ${currentPath}: ${err.message}`);
                        }
                    }));
                }
            }

            if (!isDryRun) {
                await saveMetadata(metadataPath, metadata, ssh);
                console.log('Metadata updated on NAS.');
            }

            await ssh.disconnect();

        } catch (err) {
            console.error('Revert failed:', err.message);
            process.exit(1);
        }
    });
