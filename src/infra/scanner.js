import { SSHClient } from './ssh.js';
import * as path from 'path';

export class Scanner {
    constructor(ssh) {
        this.ssh = ssh;
    }

    async scanDirectory(remotePath, deviceName) {
        try {
            // Find files and print size, timestamp, path
            const output = await this.ssh.exec(`find "${remotePath}" -type f -name "*" -exec stat -c "%s %Y %n" {} +`);

            const lines = output.split('\n').filter(line => line.trim().length > 0);
            const assets = [];

            for (const line of lines) {
                // Parse: size timestamp path
                const match = line.match(/^(\d+)\s+(\d+)\s+(.+)$/);
                if (match && match[1] && match[2] && match[3]) {
                    const size = parseInt(match[1], 10);
                    const timestamp = parseInt(match[2], 10);
                    const fullPath = match[3];

                    let relPath = fullPath;
                    if (fullPath.startsWith(remotePath)) {
                        relPath = fullPath.substring(remotePath.length);
                        if (relPath.startsWith('/')) relPath = relPath.substring(1);
                    }

                    assets.push({
                        path: relPath,
                        sourcePath: fullPath,
                        device: deviceName,
                        filename: path.basename(fullPath),
                        size: size,
                        date: new Date(timestamp * 1000)
                        // hash computed later
                    });
                }
            }
            return assets;

        } catch (err) {
            throw new Error(`Scan failed: ${err.message}`);
        }
    }
}