import { Command } from 'commander';
import * as fs from 'fs/promises';
import { SSHClient } from '../../infra/ssh.js';
import { Hasher } from '../../infra/hasher.js';
import { loadMetadata } from '../../core/metadata.js';
import { LibraryController } from '../../core/library.js';

export const planCommand = new Command('plan')
    .description('Generate an import plan from a scan result')
    .argument('<scanFile>', 'JSON scan result file')
    .requiredOption('-o, --output <file>', 'Output JSON plan file')
    .option('--meta <dir>', 'Metadata directory', 'metadata')
    .action(async (scanFile, options) => {
        const parentOpts = planCommand.parent?.opts();
        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
        };

        // We need SSH for hashing
        if (!config.host || !config.username) {
            console.error('Error: SSH host/user required for planning (hashing).');
            process.exit(1);
        }

        try {
            const assets = JSON.parse(await fs.readFile(scanFile, 'utf-8'));
            const metadata = await loadMetadata(options.meta);
            const library = new LibraryController(metadata);

            console.log(`Loaded ${assets.length} assets.`);
            console.log(`Connecting to ${config.host} for hashing...`);

            const ssh = new SSHClient();
            await ssh.connect(config);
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
            const globalMap = await hasher.hashFiles(pathsToHash);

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