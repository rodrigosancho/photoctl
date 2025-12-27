import { Command } from 'commander';
import { SSHClient } from '../../infra/ssh.js';
import { Scanner } from '../../infra/scanner.js';
import { resolveRemotePath } from '../../core/paths.js';
import * as fs from 'fs/promises';

export const scanCommand = new Command('scan')
    .description('Scan a remote folder for photos and output a JSON list')
    .argument('<remotePath>', 'Path on NAS to scan (e.g. /volume1/inbox/iphone)')
    .requiredOption('-o, --output <file>', 'Output JSON file path')
    .option('--device <device>', 'Device name (default: derived from folder name)')
    .action(async (remotePathArg, options) => {
        const parentOpts = scanCommand.parent?.opts();
        const nasRoot = parentOpts?.root || '';
        const inboxPath = parentOpts?.inbox || 'inbox';
        const config = {
            host: parentOpts?.host,
            username: parentOpts?.username,
            password: parentOpts?.password,
            privateKey: parentOpts?.privateKey,
            agent: parentOpts?.agent,
        };

        const getRemotePath = (p) => resolveRemotePath(p, nasRoot, config.username);

        const remotePath = remotePathArg.startsWith('/')
            ? remotePathArg
            : getRemotePath(`${inboxPath}/${remotePathArg}`);

        if (!config.host || !config.username) {
            console.error('Error: SSH host and username are required (via flags or env vars)');
            process.exit(1);
        }

        const device = options.device || remotePath.split('/').pop() || 'unknown_device';

        console.log(`Connecting to ${config.host}...`);
        const ssh = new SSHClient();

        try {
            await ssh.connect(config);
            console.log('Connected. Scanning...');

            const scanner = new Scanner(ssh);
            const assets = await scanner.scanDirectory(remotePath, device);

            console.log(`Found ${assets.length} files.`);

            await fs.writeFile(options.output, JSON.stringify(assets, null, 2));
            console.log(`Scan result saved to ${options.output}`);

        } catch (err) {
            console.error('Scan failed:', err.message);
            process.exit(1);
        } finally {
            await ssh.disconnect();
        }
    });