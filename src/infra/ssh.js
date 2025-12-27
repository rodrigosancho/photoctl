import { NodeSSH } from 'node-ssh';
import * as fs from 'fs';

export class SSHClient {
    constructor() {
        this.ssh = new NodeSSH();
        this.connected = false;
    }

    async connect(config) {
        if (this.connected) return;
        try {
            const connectOpts = { ...config };

            // If privateKey looks like a path, read the file
            if (connectOpts.privateKey && (connectOpts.privateKey.startsWith('/') || connectOpts.privateKey.startsWith('./') || connectOpts.privateKey.startsWith('~/'))) {
                let keyPath = connectOpts.privateKey;
                if (keyPath.startsWith('~/')) {
                    keyPath = keyPath.replace('~', process.env.HOME);
                }
                connectOpts.privateKey = fs.readFileSync(keyPath, 'utf8');
            }

            // Log connection attempt (hiding sensitive parts)
            console.log(`[SSH] Attempting connection to ${connectOpts.username}@${connectOpts.host}:${connectOpts.port || 22}`);

            await this.ssh.connect(connectOpts);
            this.connected = true;
        } catch (error) {
            throw new Error(`SSH Connection failed: ${error.message}\nConfig used: ${JSON.stringify({ ...config, password: '***', privateKey: config.privateKey ? 'provided' : 'none' })}`);
        }
    }

    async exec(command, params = [], cwd) {
        if (!this.connected) throw new Error("SSH Client not connected");

        const fullCommand = params.length > 0 ? `${command} ${params.join(' ')}` : command;

        const options = {};
        if (cwd) options.cwd = cwd;

        const execResult = await this.ssh.execCommand(fullCommand, options);

        if (execResult.code !== 0) {
            throw new Error(`Remote command failed (code ${execResult.code}): ${fullCommand}\nSTDERR: ${execResult.stderr}`);
        }

        return execResult.stdout;
    }

    async disconnect() {
        this.ssh.dispose();
        this.connected = false;
    }

    async readChunk(remotePath, sizeBytes = 65536) {
        if (!this.connected) throw new Error("SSH Client not connected");
        // We use base64 to avoid encoding issues with binary data over stdout
        const cmd = `head -c ${sizeBytes} "${remotePath}" | base64`;
        const output = await this.ssh.exec(cmd);
        return Buffer.from(output, 'base64');
    }

    /**
     * Upload a local file to a remote path using shell commands (cat/base64)
     * to avoid SFTP path resolution issues on some servers.
     */
    async uploadFile(localPath, remotePath) {
        if (!this.connected) throw new Error("SSH Client not connected");

        // Read local file as buffer
        const content = fs.readFileSync(localPath);
        const base64Content = content.toString('base64');

        // Upload in chunks to avoid command line length limits if necessary,
        // but for now let's try direct pipe.
        // echo "base64" | base64 -d > target

        // Beware of max command length. For large files we might need chunking.
        // Synology/Linux usually handles huge args reasonably well or we can pipe.
        // But node-ssh exec passes cmd as string.

        // Safer approach: use `putContent` from node-ssh if we could trust SFTP, but we can't.
        // We will write a temp file with base64 then decode it? No.

        // Stream approach via standard input?
        // node-ssh exec doesn't easily expose stdin stream.

        // Let's assume metadata files are reasonable size (< 50MB).
        // If they are huge, this might fail.

        // Wait, node-ssh `exec` returns promise with stdout.
        // It wraps `ssh2.exec`.

        // Let's use `ssh.execCommand` with `stdin`?
        // node-ssh `execCommand` takes `stdin` option!

        const cmd = `base64 -d > "${remotePath}"`;
        await this.ssh.execCommand(cmd, { stdin: base64Content });
    }

    /**
     * Download a remote file to local path using shell commands.
     */
    async downloadFile(localPath, remotePath) {
        if (!this.connected) throw new Error("SSH Client not connected");

        const cmd = `cat "${remotePath}" | base64`;
        const result = await this.ssh.execCommand(cmd, {
            // Increase max buffer if needed, usually default is generous
            maxBuffer: 100 * 1024 * 1024 // 100MB
        });

        if (result.code !== 0) {
            throw new Error(`Download failed: ${result.stderr}`);
        }

        const buffer = Buffer.from(result.stdout, 'base64');
        fs.writeFileSync(localPath, buffer);
    }
}