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

    async uploadFile(local, remote) {
        const dest = resolveRemote(remote);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(local, dest);
    }

    async downloadFile(local, remote) {
        const src = resolveRemote(remote);
        await fs.copyFile(src, local);
    }

    async exec(cmd) {
        // Parse basic commands used by Executor
        // mkdir -p "path" or 'path'
        // mv "src" "dest" or 'src' 'dest'
        // rm "target" or 'target'

        if (cmd.startsWith('[ -d ')) {
            // Check directory existence: [ -d "/path" ] && echo "yes" || echo "no"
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
            const match = cmd.match(/mkdir -p ["']?([^"']+)["']?/);
            if (match) {
                const target = match[1];
                await fs.mkdir(resolveRemote(target), { recursive: true });
            }
        } else if (cmd.startsWith('mv ')) {
            // mv 'src' 'dest'
            const args = cmd.slice(3).match(/["']([^"']+)["']/g);
            if (!args || args.length < 2) throw new Error(`Failed to parse mv command: ${cmd}`);
            const src = resolveRemote(args[0].replace(/["']/g, ''));
            const dest = resolveRemote(args[1].replace(/["']/g, ''));

            // Ensure parent of dest exists (mv command doesn't do this, but Executor calls mkdir before)
            // But just in case invoke standard rename
            try {
                await fs.rename(src, dest);
            } catch (err) {
                if (err.code === 'ENOENT') {
                    // Maybe dest dir missing?
                    await fs.mkdir(path.dirname(dest), { recursive: true });
                    await fs.rename(src, dest);
                } else {
                    throw err;
                }
            }
        } else if (cmd.startsWith('rm ')) {
            const match = cmd.match(/rm ["']?([^"']+)["']?/);
            if (match) {
                const target = match[1];
                await fs.rm(resolveRemote(target), { force: true });
            }
        } else if (cmd.startsWith('find ')) {
            // find "PATH" -depth -type d -empty
            const match = cmd.match(/find ["']?([^"']+)["']?/);
            if (!match) return '';
            const remoteRoot = match[1];
            const localRoot = resolveRemote(remoteRoot);

            // Recursive helper to find empty dirs
            const results = [];
            const getEmptyDirs = async (dir) => {
                try {
                    const entries = await fs.readdir(dir);
                    if (entries.length === 0) {
                        const rel = path.relative(testRoot, dir);
                        results.push('/' + rel);
                        return;
                    }
                    for (const entry of entries) {
                        const full = path.join(dir, entry);
                        const stat = await fs.stat(full);
                        if (stat.isDirectory()) {
                            await getEmptyDirs(full);
                        }
                    }
                } catch { } // ignore
            };
            await getEmptyDirs(localRoot);
            return results.join('\n');

        } else if (cmd.startsWith('rmdir ')) {
            const match = cmd.match(/rmdir ["']?([^"']+)["']?/);
            if (match) {
                await fs.rmdir(resolveRemote(match[1]));
            }
            return '';
        } else if (cmd.includes('exiv2') || cmd.includes('touch')) {
            // Ignore metadata writes
            return '';
        } else {
            // throw new Error(`Unknown command in mock: ${cmd}`);
            // Return empty for others to avoid breaking
            return '';
        }
    }
}

describe('Apply Integration', () => {
    let applyCommand;
    let metaRemote;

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
        // Metadata cleanup
        if (metaRemote) {
            const localName = path.basename(metaRemote);
            await fs.rm(path.resolve(localName), { recursive: true, force: true }).catch(() => { });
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
                    device: 'iphone',
                    date: new Date('2023-10-01').toISOString()
                }
            }
        ];
        const planFile = path.join(testRoot, 'plan.json');
        await fs.writeFile(planFile, JSON.stringify(plan));

        // Create metadata dir "remotely"
        metaRemote = '/metadata-apply-test';
        await fs.mkdir(resolveRemote(metaRemote), { recursive: true });

        // Run apply command
        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>')
            .option('--username <u>')
            .option('--agent <a>')
            .option('--library <p>');
        program.addCommand(applyCommand);

        // We use --apply to force execution
        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'apply',
            planFile,
            '--apply',
            '--meta', metaRemote,
            '--library', '/volume1/photos/library'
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

    test('should NOT move files in dry-run mode', async () => {
        const srcFile = '/volume1/inbox/dry.jpg';
        const srcLocal = resolveRemote(srcFile);
        await fs.mkdir(path.dirname(srcLocal), { recursive: true });
        await fs.writeFile(srcLocal, 'dry-content');

        const plan = [{
            action: 'IMPORT',
            targetPath: '2023/10/dry.jpg',
            asset: { path: srcFile, sourcePath: srcFile, hash: 'dry', device: 'test', date: new Date().toISOString() }
        }];
        const planFile = path.join(testRoot, 'dry-plan.json');
        await fs.writeFile(planFile, JSON.stringify(plan));

        const metaRemote = '/metadata-dry';
        await fs.mkdir(resolveRemote(metaRemote), { recursive: true });

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(applyCommand);

        // Run WITHOUT --apply
        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'apply',
            planFile,
            '--meta', metaRemote
        ]);

        // Verify source still exists
        assert.ok((await fs.stat(srcLocal)).isFile());
        // Verify dest does NOT exist
        const destLocal = resolveRemote('/volume1/photos/library/2023/10/dry.jpg');
        try {
            await fs.stat(destLocal);
            assert.fail('Dest should not exist in dry run');
        } catch (e) { assert.strictEqual(e.code, 'ENOENT'); }
    });

    test('should revert files with --revert flag and clean up', async () => {
        // Setup: File already imported in library
        const destFile = '/volume1/photos/library/2023/10/revert.jpg';
        const destLocal = resolveRemote(destFile);
        const sourceFile = '/volume1/inbox/revert.jpg';
        const sourceLocal = resolveRemote(sourceFile);

        await fs.mkdir(path.dirname(destLocal), { recursive: true });
        await fs.writeFile(destLocal, 'revert-content');
        // Ensure source dir exists (so we can revert to it)
        await fs.mkdir(path.dirname(sourceLocal), { recursive: true });

        // Create plan that produced this
        const plan = [{
            action: 'IMPORT',
            targetPath: '2023/10/revert.jpg',
            asset: {
                path: sourceFile,
                sourcePath: sourceFile,
                hash: 'rev',
                device: 'test',
                date: new Date().toISOString()
            }
        }];
        const planFile = path.join(testRoot, 'revert-plan.json');
        await fs.writeFile(planFile, JSON.stringify(plan));

        metaRemote = '/metadata-revert';
        await fs.mkdir(resolveRemote(metaRemote), { recursive: true });

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(applyCommand);

        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'apply',
            planFile,
            '--revert',
            '--meta', metaRemote,
            '--library', '/volume1/photos/library'
        ]);

        // Verify moves back to source
        const restoredContent = await fs.readFile(sourceLocal, 'utf-8');
        assert.strictEqual(restoredContent, 'revert-content');

        // Verify dest file is gone
        try {
            await fs.stat(destLocal);
            assert.fail('Destination file should be gone');
        } catch (e) { assert.strictEqual(e.code, 'ENOENT'); }

        // Verify cleanup: destination directory /volume1/photos/library/2023/10 should be gone (if empty)
        // Since we only had one file, it should be empty now.
        // check mock find logic: it returns empty dirs. 
        // We need to check if 2023/10 is gone.
        try {
            await fs.stat(path.dirname(destLocal));
            // It might exist if our mock find didn't list it or cleanup failed? 
            // Our mock find lists empty dirs. 
            // cleanupEmptyDirs uses that list to rmdir.
            // If it works, it should be gone.
            assert.fail('Destination directory should be cleaned up');
        } catch (e) { assert.strictEqual(e.code, 'ENOENT'); }
    });
});
