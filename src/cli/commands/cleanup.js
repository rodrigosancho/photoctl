import { Command } from 'commander';
import { SSHClient } from '../../infra/ssh.js';

export const cleanupCommand = new Command('cleanup')
    .description('Remove empty directories from a remote path')
    .argument('<remotePath>', 'Path on NAS to clean up')
    .option('--dry-run', 'Show what would be removed without deleting', false)
    .action(async (remotePath, options) => {
        const parentOpts = cleanupCommand.parent?.opts();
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

            // Portably find and list empty directories
            // -depth ensures we process subdirectories before parents
            const findCmd = `find "${remotePath}" -depth -type d -empty`;
            const output = await ssh.exec(findCmd);
            const dirs = output.split('\n').filter(d => d.trim().length > 0);

            if (dirs.length === 0) {
                console.log('No empty directories found.');
                return;
            }

            console.log(`Found ${dirs.length} empty directories.`);

            if (options.dryRun) {
                console.log('DRY-RUN: The following directories would be removed:');
                dirs.forEach(d => console.log(`  [EMPTY] ${d}`));
            } else {
                for (const dir of dirs) {
                    process.stdout.write(`Removing ${dir}... `);
                    try {
                        await ssh.exec(`rmdir "${dir}"`);
                        console.log('Done.');
                    } catch (err) {
                        console.log(`Failed: ${err.message}`);
                    }
                }
                console.log('Cleanup complete.');
            }

        } catch (err) {
            console.error('Cleanup failed:', err.message);
            process.exit(1);
        } finally {
            await ssh.disconnect();
        }
    });
