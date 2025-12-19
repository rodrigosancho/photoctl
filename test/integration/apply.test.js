import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import esmock from 'esmock';

// Global state for communicating with the mock
let testRoot;

// Helper to resolve "remote" paths (starting with /) to the local test root
const resolveRemote = (remotePath) => {
    // remotePath is absolute like /volume1/photos...
    // We want testRoot/volume1/photos...
    // Strip leading slash to avoid absolute path confusion
    const relative = remotePath.startsWith('/') ? remotePath.slice(1) : remotePath;
    return path.join(testRoot, relative);
};

// Mock SSH Client that executes commands locally on the FS
class LocalFSSSHClient {
    async connect() { }
    async disconnect() { }

    async exec(cmd) {
        // Parse basic commands used by Executor
        // mkdir -p "path"
        // mv "src" "dest"
        // rm "target"

        if (cmd.startsWith('mkdir -p ')) {
            const target = this.extractPath(cmd, 'mkdir -p ');
            await fs.mkdir(resolveRemote(target), { recursive: true });
        } else if (cmd.startsWith('mv ')) {
            const parts = this.parseMove(cmd);
            const src = resolveRemote(parts.src);
            const dest = resolveRemote(parts.dest);
            // Ensure parent of dest exists (mv command doesn't do this, but Executor calls mkdir before)
            // But just in case invoke standard rename
            await fs.rename(src, dest);
        } else if (cmd.startsWith('rm ')) {
            const target = this.extractPath(cmd, 'rm ');
            await fs.rm(resolveRemote(target), { force: true });
        } else {
            throw new Error(`Unknown command in mock: ${cmd}`);
        }
    }

    extractPath(cmd, prefix) {
        // Simple quote parsing, assumes paths are quoted
        const raw = cmd.slice(prefix.length);
        return raw.replace(/^"|"$/g, '');
    }

    parseMove(cmd) {
        // Format: mv "src" "dest"
        // Regex to split safely?
        // Let's assume standard "src" "dest" structure
        const args = cmd.slice(3).match(/"([^"]+)"/g);
        if (!args || args.length !== 2) throw new Error(`Failed to parse mv command: ${cmd}`);
        return {
            src: args[0].replace(/"/g, ''),
            dest: args[1].replace(/"/g, '')
        };
    }
}

describe('Apply Integration', () => {
    let applyCommand;

    beforeEach(async () => {
        // Create unique temp dir for this test
        testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-ctl-test-'));

        // Import command with mocked SSH
        const module = await esmock('../../src/cli/commands/apply.js', {
            '../../src/infra/ssh.js': {
                SSHClient: LocalFSSSHClient
            }
        });
        applyCommand = module.applyCommand;
    });

    afterEach(async () => {
        // Cleanup
        if (testRoot) {
            await fs.rm(testRoot, { recursive: true, force: true });
        }
    });

    test('should actually move files on disk based on plan', async () => {
        // Setup "Remote" file system in testRoot
        const srcFile = '/volume1/inbox/test.jpg';
        const srcLocal = resolveRemote(srcFile);

        await fs.mkdir(path.dirname(srcLocal), { recursive: true });
        await fs.writeFile(srcLocal, 'fake-image-content');

        // Create plan file
        const plan = [
            {
                action: 'IMPORT',
                targetPath: '2023/10/test.jpg',
                asset: {
                    path: srcFile,
                    sourcePath: srcFile,
                    hash: 'abc',
                    device: 'iphone'
                }
            }
        ];
        const planFile = path.join(testRoot, 'plan.json');
        await fs.writeFile(planFile, JSON.stringify(plan));

        // Create metadata dir locally
        const metaDir = path.join(testRoot, 'metadata');
        await fs.mkdir(metaDir, { recursive: true });

        // Run apply command
        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>');
        program.addCommand(applyCommand);

        // We use --apply to force execution
        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'apply',
            planFile,
            '--apply',
            '--meta', metaDir
        ]);

        // Verify file moved
        // Expected destination: /volume1/photos/library/2023/10/test.jpg
        const expectedDest = '/volume1/photos/library/2023/10/test.jpg';
        const destLocal = resolveRemote(expectedDest);

        // Source should be gone
        try {
            await fs.stat(srcLocal);
            assert.fail('Source file should have been moved');
        } catch (err) {
            assert.strictEqual(err.code, 'ENOENT');
        }

        // Dest should exist
        const stat = await fs.stat(destLocal);
        assert.ok(stat.isFile());

        const content = await fs.readFile(destLocal, 'utf-8');
        assert.strictEqual(content, 'fake-image-content');
    });
});
