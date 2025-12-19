import { NodeSSH } from 'node-ssh';

export class SSHClient {
    constructor() {
        this.ssh = new NodeSSH();
        this.connected = false;
    }

    async connect(config) {
        if (this.connected) return;
        try {
            await this.ssh.connect(config);
            this.connected = true;
        } catch (error) {
            throw new Error(`SSH Connection failed: ${error.message}`);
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
}