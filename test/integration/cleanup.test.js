import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import esmock from 'esmock';

let testRoot;

// Helper to resolve "remote" paths
const resolveRemote = (remotePath) => {
    const relative = remotePath.startsWith('/') ? remotePath.slice(1) : remotePath;
    return path.join(testRoot, relative);
};

// Recursive helper to find empty dirs
async function findEmptyDirs(dir, list = []) {
    const names = await fs.readdir(dir);
    if (names.length === 0) {
        // It's empty
        return true;
    }

    let allEmpty = true;
    for (const name of names) {
        const fullPath = path.join(dir, name);
        const stats = await fs.stat(fullPath);
        if (stats.isDirectory()) {
            const isEmpty = await findEmptyDirs(fullPath, list);
            if (isEmpty) {
                // Determine remote path
                const rel = path.relative(testRoot, fullPath);
                list.push('/' + rel);
            } else {
                allEmpty = false;
            }
        } else {
            allEmpty = false;
        }
    }
    return false; // If it has files or non-empty subdirs, it's not empty itself (strictly for 'find -empty')
    // Wait, find -type d -empty matches directories that contain NO files and NO subdirectories.
    // My logic above is slightly complex.
    // Simplification: just check readdir. 
    // BUT -depth means children are processed first. 
    // The command `find ... -empty` usually finds leaf empty dirs.
    // If we delete leaf empty dir, parent becomes empty? 
    // `cleanup.js` gets the list UP FRONT. So it only deletes what is currently empty.
}

async function getEmptyDirs(dir) {
    const list = [];
    const traverse = async (current) => {
        const names = await fs.readdir(current);
        if (names.length === 0) {
            const rel = path.relative(testRoot, current);
            list.push('/' + rel);
            return;
        }
        for (const name of names) {
            const full = path.join(current, name);
            const stats = await fs.stat(full);
            if (stats.isDirectory()) {
                await traverse(full);
            }
        }
    };
    await traverse(dir);
    return list;
}

class LocalFSSSHClient {
    async connect() { }
    async disconnect() { }

    async exec(cmd) {
        // find "PATH" -depth -type d -empty
        if (cmd.startsWith('find ')) {
            const match = cmd.match(/find "([^"]+)"/);
            if (match) {
                const remoteDir = match[1];
                const localDir = resolveRemote(remoteDir);
                try {
                    const dirs = await getEmptyDirs(localDir);
                    // Mock find output
                    return dirs.join('\n');
                } catch {
                    return '';
                }
            }
        }

        // rmdir "PATH"
        if (cmd.startsWith('rmdir ')) {
            const match = cmd.match(/rmdir "([^"]+)"/);
            if (match) {
                const target = resolveRemote(match[1]);
                await fs.rmdir(target);
                return '';
            }
        }
        return '';
    }
}

describe('Cleanup Command', () => {
    let cleanupCommand;

    beforeEach(async () => {
        testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-cleanup-'));
        const module = await esmock('../../src/cli/commands/cleanup.js', {
            '../../src/infra/ssh.js': { SSHClient: LocalFSSSHClient }
        });
        cleanupCommand = module.cleanupCommand;
    });

    afterEach(async () => {
        if (testRoot) await fs.rm(testRoot, { recursive: true, force: true });
    });

    test('should remove empty directories', async () => {
        // Setup:
        // /volume1/data/empty1
        // /volume1/data/not_empty/file.txt
        // /volume1/data/nested/empty2

        const base = path.join(testRoot, 'volume1/data');
        await fs.mkdir(path.join(base, 'empty1'), { recursive: true });
        await fs.mkdir(path.join(base, 'not_empty'), { recursive: true });
        await fs.writeFile(path.join(base, 'not_empty/file.txt'), 'data');
        await fs.mkdir(path.join(base, 'nested/empty2'), { recursive: true });

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(cleanupCommand);

        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'cleanup',
            '/volume1/data'
        ]);

        // Verify empty1 and nested/empty2 are gone
        try {
            await fs.stat(path.join(base, 'empty1'));
            assert.fail('empty1 should be gone');
        } catch (e) { assert.strictEqual(e.code, 'ENOENT'); }

        try {
            await fs.stat(path.join(base, 'nested/empty2'));
            assert.fail('nested/empty2 should be gone');
        } catch (e) { assert.strictEqual(e.code, 'ENOENT'); }

        // Verify not_empty and nested exist
        assert.ok((await fs.stat(path.join(base, 'not_empty'))).isDirectory());
        assert.ok((await fs.stat(path.join(base, 'nested'))).isDirectory());
    });

    test('should respect dry-run', async () => {
        const base = path.join(testRoot, 'volume1/data_dry');
        await fs.mkdir(path.join(base, 'empty_dry'), { recursive: true });

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(cleanupCommand);

        await program.parseAsync([
            'node', 'tool',
            '--host', 'localhost',
            '--username', 'test',
            'cleanup',
            '/volume1/data_dry',
            '--dry-run'
        ]);

        // Should still exist
        assert.ok((await fs.stat(path.join(base, 'empty_dry'))).isDirectory());
    });
});
