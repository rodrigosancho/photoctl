import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert';
import esmock from 'esmock';
import fs from 'fs';

describe('SSHClient', () => {
    let SSHClient;
    let mockNodeSSH;
    let mockSSHInstance;

    beforeEach(async () => {
        mockSSHInstance = {
            connect: async () => { },
            dispose: () => { },
            execCommand: async () => ({ code: 0, stdout: '', stderr: '' })
        };

        mockNodeSSH = class {
            constructor() { return mockSSHInstance; }
        };

        const module = await esmock('../../src/infra/ssh.js', {
            'node-ssh': { NodeSSH: mockNodeSSH }
        });
        SSHClient = module.SSHClient;
    });

    test('should connect with correct config', async () => {
        const client = new SSHClient();
        let connectOpts;
        mockSSHInstance.connect = async (opts) => { connectOpts = opts; };

        await client.connect({ host: 'example.com', username: 'user', password: 'pwd' });
        assert.strictEqual(connectOpts.host, 'example.com');
        assert.strictEqual(connectOpts.username, 'user');
    });

    test('should read private key from file', async () => {
        const client = new SSHClient();
        let connectOpts;
        mockSSHInstance.connect = async (opts) => { connectOpts = opts; };

        // Create temp key file
        const keyFile = 'test_key';
        fs.writeFileSync(keyFile, 'DATA');

        try {
            await client.connect({ host: 'h', username: 'u', privateKey: './' + keyFile });
            assert.strictEqual(connectOpts.privateKey, 'DATA');
        } finally {
            fs.unlinkSync(keyFile);
        }
    });

    test('exec should return stdout on success', async () => {
        const client = new SSHClient();
        await client.connect({});
        mockSSHInstance.execCommand = async () => ({ code: 0, stdout: 'hello', stderr: '' });

        const output = await client.exec('echo hello');
        assert.strictEqual(output, 'hello');
    });

    test('exec should throw on failure', async () => {
        const client = new SSHClient();
        await client.connect({});
        mockSSHInstance.execCommand = async () => ({ code: 1, stdout: '', stderr: 'error' });

        await assert.rejects(async () => await client.exec('fail'), /Remote command failed/);
    });

    test('uploadFile should use base64', async () => {
        const client = new SSHClient();
        await client.connect({});

        const localFile = 'test_upload.txt';
        fs.writeFileSync(localFile, 'hello');

        let cmd, opts;
        mockSSHInstance.execCommand = async (c, o) => {
            cmd = c;
            opts = o;
            return { code: 0 };
        };

        try {
            await client.uploadFile(localFile, 'remote.txt');
            // Check command was base64 decode
            assert.match(cmd, /base64 -d > "remote.txt"/);
            // Check stdin has base64 of hello (aGVsbG8=)
            const b64 = Buffer.from('hello').toString('base64');
            assert.strictEqual(opts.stdin, b64);
        } finally {
            fs.unlinkSync(localFile);
        }
    });

    test('downloadFile should use base64', async () => {
        const client = new SSHClient();
        await client.connect({});
        const localFile = 'test_download.txt';

        // Mock returning base64 of 'world' -> d29ybGQ=
        mockSSHInstance.execCommand = async (c) => {
            if (c.includes('cat')) return { code: 0, stdout: 'd29ybGQ=\n' }; // base64 of world
            return { code: 1 };
        };

        try {
            await client.downloadFile(localFile, 'remote.txt');
            const content = fs.readFileSync(localFile, 'utf8');
            assert.strictEqual(content, 'world');
        } finally {
            if (fs.existsSync(localFile)) fs.unlinkSync(localFile);
        }
    });

    test('readChunk should use head and base64', async () => {
        const client = new SSHClient();
        await client.connect({});

        mockSSHInstance.execCommand = async () => {
            // Expect: head -c 65536 "path" | base64
            return { code: 0, stdout: 'd29ybGQ=' };
        };

        const buffer = await client.readChunk('path');
        assert.strictEqual(buffer.toString(), 'world');
    });
});
