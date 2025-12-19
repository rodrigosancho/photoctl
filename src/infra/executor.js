import { SSHClient } from './ssh.js';
import * as path from 'path';

export class Executor {
    constructor(ssh, dryRun = true) {
        this.ssh = ssh;
        this.dryRun = dryRun;
    }

    async ensureDir(remotePath) {
        const cmd = `mkdir -p "${remotePath}"`;
        if (this.dryRun) {
            console.log(`[DRY-RUN] ${cmd}`);
            return;
        }
        await this.ssh.exec(cmd);
    }

    async moveFile(src, dest) {
        const destDir = path.dirname(dest);

        if (this.dryRun) {
            console.log(`[DRY-RUN] mkdir -p "${destDir}"`);
            console.log(`[DRY-RUN] mv "${src}" "${dest}"`);
            return;
        }

        await this.ssh.exec(`mkdir -p "${destDir}"`);
        await this.ssh.exec(`mv "${src}" "${dest}"`);
    }

    async deleteFile(target) {
        const cmd = `rm "${target}"`;
        if (this.dryRun) {
            console.log(`[DRY-RUN] ${cmd}`);
            return;
        }
        if (target.trim() === '/' || target.trim().length < 5) {
            throw new Error(`Refusing to delete unsafe path: ${target}`);
        }
        await this.ssh.exec(cmd);
    }
}