import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert';
import { Hasher } from '../../src/infra/hasher.js';

describe('Hasher', () => {
    let mockSSH;
    let hasher;

    beforeEach(() => {
        mockSSH = {
            exec: async () => ''
        };
        hasher = new Hasher(mockSSH);
    });

    test('hashFile returns hash', async () => {
        mockSSH.exec = async (cmd) => {
            if (cmd === 'sha1sum "/path/to/file"') {
                return 'da39a3ee5e6b4b0d3255bfef95601890afd80709  /path/to/file\n';
            }
            return '';
        };
        const hash = await hasher.hashFile('/path/to/file');
        assert.strictEqual(hash, 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
    });

    test('hashFile throws on error', async () => {
        mockSSH.exec = async () => { throw new Error('SSH Error'); };
        await assert.rejects(async () => await hasher.hashFile('foo'), /Hashing failed/);
    });

    test('hashFiles processes in chunks', async () => {
        const files = Array.from({ length: 60 }, (_, i) => `/file${i}`);

        let calls = 0;
        mockSSH.exec = async (cmd) => {
            calls++;
            // cmd will be "sha1sum "/file0" "/file1" ..."
            // Generate fake output
            // parse args (skip "sha1sum ")
            const args = cmd.slice(8).match(/"[^"]+"/g);
            return args.map(p => {
                const path = p.replace(/"/g, '');
                return `da39a3ee5e6b4b0d3255bfef95601890afd80709  ${path}`;
            }).join('\n');
        };

        const results = await hasher.hashFiles(files);
        assert.strictEqual(results.size, 60);
        // 60 files, chunk size 50 -> 2 chunks (50 + 10)
        assert.strictEqual(calls, 2);
    });

    test('hashFiles falls back to individual on batch failure', async () => {
        const files = ['/file1', '/file2'];

        // Fail batch
        mockSSH.exec = async (cmd) => {
            if (cmd.includes('file1') && cmd.includes('file2')) {
                throw new Error('Batch too large');
            }
            // Individual
            if (cmd.includes('file1')) return 'hash1  /file1';
            if (cmd.includes('file2')) return 'hash2  /file2';
        };

        const results = await hasher.hashFiles(files);
        assert.strictEqual(results.get('/file1'), 'hash1');
        assert.strictEqual(results.get('/file2'), 'hash2');
    });
});
