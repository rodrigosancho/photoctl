// import { SSHClient } from './ssh.js';
// import * as path from 'path';

export class Hasher {
    constructor(ssh) {
        this.ssh = ssh;
    }

    async hashFile(remoteFullPath) {
        try {
            const output = await this.ssh.exec(`sha1sum "${remoteFullPath}"`);
            const parts = output.split(/\s+/);
            const hash = parts[0];
            if (!hash) throw new Error('No hash returned');
            return hash.trim();
        } catch (err) {
            throw new Error(`Hashing failed for ${remoteFullPath}: ${err.message}`);
        }
    }

    async hashFiles(remoteFullPaths, onProgress) {
        const results = new Map();
        const CHUNK_SIZE = 50;
        let processed = 0;
        const total = remoteFullPaths.length;

        for (let i = 0; i < remoteFullPaths.length; i += CHUNK_SIZE) {
            const chunk = remoteFullPaths.slice(i, i + CHUNK_SIZE);
            const args = chunk.map(p => `"${p}"`).join(' ');
            try {
                const output = await this.ssh.exec(`sha1sum ${args}`);
                const lines = output.split('\n');
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const parts = line.match(/^([a-f0-9]{40})\s+(.+)$/);
                    if (parts && parts[1] && parts[2]) {
                        const hash = parts[1];
                        const fpath = parts[2];
                        results.set(fpath, hash);
                    }
                }

                processed += chunk.length;
                if (onProgress) onProgress(processed, total);
            } catch (e) {
                console.error(`Batch hash failed, processing individually: ${e.message}`);
                for (const f of chunk) {
                    try {
                        const h = await this.hashFile(f);
                        results.set(f, h);
                    } catch {
                        // ignore
                    }
                }
            }
        }
        return results;
    }
}