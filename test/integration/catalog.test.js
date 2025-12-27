import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import esmock from 'esmock';

// Global state for communicating with the mock
let testRoot;

// Helper to resolve "remote" paths (starting with /) to the local test root
const resolveRemote = (remotePath) => {
    // remotePath is absolute like /volume1/photos...
    // We want testRoot/volume1/photos...
    const relative = remotePath.startsWith('/') ? remotePath.slice(1) : remotePath;
    return path.join(testRoot, relative);
};

// Helper: recursive readdir to find files
async function getFiles(dir) {
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    const files = await Promise.all(dirents.map((dirent) => {
        const res = path.resolve(dir, dirent.name);
        return dirent.isDirectory() ? getFiles(res) : res;
    }));
    return Array.prototype.concat(...files);
}

// Mock SSH Client
class LocalFSSSHClient {
    async connect() {
        this.ssh = {
            putFile: async (local, remote) => {
                const dest = resolveRemote(remote);
                await fs.mkdir(path.dirname(dest), { recursive: true });
                await fs.copyFile(local, dest);
            },
            getFile: async (local, remote) => {
                const src = resolveRemote(remote);
                await fs.copyFile(src, local);
            }
        };
    }
    async disconnect() { }

    async exec(cmd) {
        // Check directory existence: [ -d "/path" ] && echo "yes" || echo "no"
        if (cmd.startsWith('[ -d ')) {
            const match = cmd.match(/\[ -d ["']?([^"']+)["']? \]/);
            if (match) {
                const target = resolveRemote(match[1]);
                try {
                    const stats = await fs.stat(target);
                    return stats.isDirectory() ? 'yes' : 'no';
                } catch {
                    return 'no';
                }
            }
        }

        if (cmd.startsWith('mkdir -p ')) {
            // Extract path. mkdir -p "PATH"
            const match = cmd.match(/mkdir -p ["']?([^"']+)["']?/);
            if (match) {
                const target = resolveRemote(match[1]);
                await fs.mkdir(target, { recursive: true });
                return '';
            }
        }

        // Mock find command used by Scanner
        // find "/path" -type f -name "*" -exec stat -c "%s %Y %n" {} +
        if (cmd.startsWith('find ')) {
            // Extract path. Rough parsing: find "PATH" ...
            const match = cmd.match(/find (?:["']([^"']+)["']|([^ ]+))/);
            if (!match) throw new Error(`Mock: Could not parse find command: ${cmd}`);
            const remoteDir = match[1] || match[2];
            const localDir = resolveRemote(remoteDir);

            try {
                const files = await getFiles(localDir);
                const results = [];
                for (const file of files) {
                    const stats = await fs.stat(file);
                    // Output format: sizes timestamp fullRemotePath
                    // We need to reconstruct fullRemotePath from local file path
                    // local: testRoot/volume1...
                    // remote: /volume1...
                    const rel = path.relative(testRoot, file);
                    const remotePath = '/' + rel; // simplistic

                    // Scanner expects: size timestamp path
                    results.push(`${stats.size} ${Math.floor(stats.mtimeMs / 1000)} ${remotePath}`);
                }
                return results.join('\n');
            } catch (err) {
                // If dir doesn't exist, generic find error or empty
                return '';
            }
        }

        // Mock sha1sum used by Hasher
        // sha1sum "file1" "file2" ...
        if (cmd.startsWith('sha1sum ')) {
            // Extract paths. sha1sum "p1" "p2" ...
            // We can match all "..." or '...'
            const paths = cmd.match(/["']([^"']+)["']/g);
            if (!paths) throw new Error(`Mock: Could not parse sha1sum command: ${cmd}`);

            let output = '';
            for (const pQuoted of paths) {
                const p = pQuoted.replace(/["']/g, ''); // strip quotes
                const localP = resolveRemote(p);
                try {
                    const content = await fs.readFile(localP);
                    const hash = crypto.createHash('sha1').update(content).digest('hex');
                    // Output: hash  path
                    // sha1sum output usually separates by two spaces
                    output += `${hash}  ${p}\n`;
                } catch (err) {
                    // ignore missing
                }
            }
            return output;
        }

        throw new Error(`Unknown command in mock: ${cmd}`);
    }
}

describe('Catalog Integration', () => {
    let catalogCommand;

    beforeEach(async () => {
        testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-ctl-test-catalog-'));

        const module = await esmock('../../src/cli/commands/index.js', {
            '../../src/infra/ssh.js': {
                SSHClient: LocalFSSSHClient
            }
        });
        catalogCommand = module.indexCommand;
    });

    afterEach(async () => {
        if (testRoot) {
            await fs.rm(testRoot, { recursive: true, force: true });
        }
        await fs.rm('metadata-catalog-test', { recursive: true, force: true }).catch(() => { });
    });

    test('should scan existing library and populate metadata', async () => {
        // 1. Setup existing library in testRoot
        const libPath = '/volume1/photos/library';
        const localLib = resolveRemote(libPath);

        // Create 2023/photo1.jpg
        const dir1 = path.join(localLib, '2023');
        await fs.mkdir(dir1, { recursive: true });
        const file1 = path.join(dir1, 'photo1.jpg');
        await fs.writeFile(file1, 'content-A');

        // Create 2023/vacation/photo2.jpg
        const dir2 = path.join(localLib, '2023', 'vacation');
        await fs.mkdir(dir2, { recursive: true });
        const file2 = path.join(dir2, 'photo2.jpg');
        await fs.writeFile(file2, 'content-B');

        // 2. Prepare metadata dir (empty)
        const metaDir = '/metadata-catalog-test';
        await fs.mkdir(resolveRemote(metaDir), { recursive: true });

        // 3. Run catalog command
        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>')
            .option('--username <u>')
            .option('--agent <a>')
            .option('--library <p>');
        program.addCommand(catalogCommand);

        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'index',
            // No explicit path arg, so it uses --library and defaults to type='library'
            '--meta', metaDir,
            '--library', libPath // Ensure it matches argument
        ]);

        // 4. Verification
        // Check hashes.json
        const hashesPath = resolveRemote(path.join(metaDir, 'hashes.json'));
        const hashesContent = await fs.readFile(hashesPath, 'utf-8');
        const hashes = JSON.parse(hashesContent);

        // Calculate expected hashes
        const hashA = crypto.createHash('sha1').update('content-A').digest('hex');
        const hashB = crypto.createHash('sha1').update('content-B').digest('hex');

        assert.ok(hashes[hashA], 'Hash A should exist');
        assert.ok(hashes[hashB], 'Hash B should exist');

        assert.strictEqual(hashes[hashA].finalPath, '2023/photo1.jpg');
        assert.strictEqual(hashes[hashB].finalPath, '2023/vacation/photo2.jpg');
        // Scanner extracts top-level folder as source if present (e.g. 2023)
        assert.strictEqual(hashes[hashA].source, '2023');

        // Check imported.json
        const importedPath = resolveRemote(path.join(metaDir, 'imported.json'));
        const importedContent = await fs.readFile(importedPath, 'utf-8');
        const imported = JSON.parse(importedContent);

        assert.strictEqual(imported.length, 2);
        const paths = imported.map(i => i.finalPath).sort();
        assert.deepStrictEqual(paths, ['2023/photo1.jpg', '2023/vacation/photo2.jpg']);
    });
});
