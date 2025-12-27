import * as path from 'path';
import * as fs from 'fs/promises';

export const DEFAULT_META_PATH = 'metadata';

export class MetadataManager {
    constructor(remoteBaseDir, ssh = null) {
        this.remoteBaseDir = remoteBaseDir;
        this.ssh = ssh;
        // Local cache path
        this.localBaseDir = path.join('tmp', path.basename(remoteBaseDir) || DEFAULT_META_PATH);

        // Data store
        this.hashes = {};
        this.imported = [];
    }

    async load() {
        // Ensure local dir exists
        await fs.mkdir(this.localBaseDir, { recursive: true });

        // Download if SSH available
        if (this.ssh) {
            for (const file of ['hashes.json', 'imported.json']) {
                const remotePath = path.posix.join(this.remoteBaseDir, file);
                const localPath = path.join(this.localBaseDir, file);
                try {
                    process.stdout.write(`Downloading ${file} from NAS... `);
                    await this.ssh.downloadFile(localPath, remotePath);
                    process.stdout.write('Done\n');
                } catch (err) {
                    process.stdout.write(`Not found on NAS (starting fresh): ${err.message}\n`);
                }
            }
        }

        // Load from local disk
        try {
            const data = await fs.readFile(path.join(this.localBaseDir, 'hashes.json'), 'utf-8');
            this.hashes = JSON.parse(data);
        } catch {
            this.hashes = {};
        }

        try {
            const data = await fs.readFile(path.join(this.localBaseDir, 'imported.json'), 'utf-8');
            this.imported = JSON.parse(data);
        } catch {
            this.imported = [];
        }
    }

    async save() {
        await fs.mkdir(this.localBaseDir, { recursive: true });

        // Save locally
        await fs.writeFile(
            path.join(this.localBaseDir, 'hashes.json'),
            JSON.stringify(this.hashes, null, 2)
        );
        await fs.writeFile(
            path.join(this.localBaseDir, 'imported.json'),
            JSON.stringify(this.imported, null, 2)
        );

        // Upload if SSH available
        if (this.ssh) {
            console.log(`Uploading metadata to NAS (${this.remoteBaseDir})...`);
            await this.ssh.exec(`mkdir -p "${this.remoteBaseDir}"`);
            for (const file of ['hashes.json', 'imported.json']) {
                const remotePath = path.posix.join(this.remoteBaseDir, file);
                const localPath = path.join(this.localBaseDir, file);
                await this.ssh.uploadFile(localPath, remotePath);
            }
        }
    }

    getAsset(hash) {
        return this.hashes[hash];
    }

    setAsset(hash, data) {
        this.hashes[hash] = data;
    }

    addImported(entry) {
        this.imported.push(entry);
    }

    removeImported(hash) {
        this.imported = this.imported.filter(i => i.hash !== hash);
    }

    reset() {
        this.hashes = {};
        this.imported = [];
    }
}
