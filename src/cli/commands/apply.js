import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Executor } from '../../infra/executor.js';
import { MetadataManager } from '../../core/metadata-manager.js';
import { PlanExecutor } from '../../core/plan-executor.js';
import { resolveRemotePath } from '../../core/paths.js';

export const applyCommand = new Command('apply')
    .description('Execute or revert an import plan')
    .argument('<planFile>', 'JSON plan file')
    .option('--apply', 'Execute the import plan (default is dry-run)')
    .option('--revert', 'Revert the import plan (undo changes)')
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .option('--clean-metadata', 'Force clean metadata for all imported files (useful for WhatsApp)', false)
    .option('--force', 'Overwrite existing files if destination exists (dangerous)', false)
    .action(async (planFile, options) => {
        if (options.apply && options.revert) {
            console.error('Error: Cannot specify both --apply and --revert.');
            process.exit(1);
        }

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

        // Determine mode and execution status
        const isRevert = !!options.revert;
        const isExecute = options.apply || options.revert;
        const isDryRun = !isExecute;

        // Logging status
        if (isDryRun) {
            console.log('DRY-RUN MODE (APPLY). Pass --apply to execute or --revert to undo.');
        } else {
            console.warn(`WARNING: EXECUTION MODE (${isRevert ? 'REVERT' : 'APPLY'}). Changes will be made to NAS.`);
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

            const metadataManager = new MetadataManager(metadataPath, ssh);
            await metadataManager.load();

            const executor = new Executor(ssh, isDryRun);
            const planExecutor = new PlanExecutor(executor, metadataManager, console);

            await planExecutor.execute(plans, {
                isRevert,
                isDryRun,
                force: options.force,
                cleanMetadata: options.cleanMetadata,
                libraryRoot,
                duplicatesRoot,
                rejectedRoot
            });

            // Save Metadata
            if (!isDryRun) {
                await metadataManager.save();
                console.log('Metadata updated on NAS.');
            }

            await ssh.disconnect();

        } catch (err) {
            console.error('Operation failed:', err.message);
            process.exit(1);
        }
    });