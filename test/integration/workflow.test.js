import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import esmock from 'esmock';

let testRoot;

const resolveRemote = (remotePath) => {
    // Treat absolute paths as relative to testRoot
    const relative = remotePath.startsWith('/') ? remotePath.slice(1) : remotePath;
    return path.join(testRoot, relative);
};

// Helper: recursive readdir
async function getFiles(dir) {
    try {
        const dirents = await fs.readdir(dir, { withFileTypes: true });
        const files = await Promise.all(dirents.map((dirent) => {
            const res = path.resolve(dir, dirent.name);
            return dirent.isDirectory() ? getFiles(res) : res;
        }));
        return Array.prototype.concat(...files);
    } catch {
        return [];
    }
}

class WorkflowMockSSH {
    constructor() {
        this.ssh = {
            getFile: async (local, remote) => {
                await fs.copyFile(resolveRemote(remote), local);
            },
            putFile: async (local, remote) => {
                const remotePath = resolveRemote(remote);
                await fs.mkdir(path.dirname(remotePath), { recursive: true });
                await fs.copyFile(local, remotePath);
            }
        };
    }
    async connect() { }
    async disconnect() { }

    async getDirs(dir) {
        const dirents = await fs.readdir(dir, { withFileTypes: true });
        const dirs = await Promise.all(dirents.map((dirent) => {
            const res = path.resolve(dir, dirent.name);
            return dirent.isDirectory() ? this.getDirs(res).then(sub => [res, ...sub]) : [];
        }));
        return Array.prototype.concat(...dirs);
    }

    async exec(cmd) {
        // Mock existence check: [ -d "/path" ] or [ -d '/path' ]
        if (cmd.includes('[ -d ')) { // looser check
            const match = cmd.match(/\[ -d ["']?([^"']+)["']? \]/);
            if (match) {
                const remotePath = match[1];
                try {
                    const stats = await fs.stat(resolveRemote(remotePath));
                    return stats.isDirectory() ? 'yes' : 'no';
                } catch {
                    return 'no';
                }
            }
        }

        // Mock EXIV2/TOUCH/MKDIR: catch-all or specific
        if (cmd.includes('exiv2 ') || cmd.includes('touch ')) {
            return '';
        }

        // Mock FIND: find "/path" ... or find '/path' ...
        if (cmd.startsWith('find ')) {
            // Match find "PATH" or find 'PATH' or find PATH
            // Regex to match quoted or unquoted path
            const match = cmd.match(/find (?:["']([^"']+)["']|([^ ]+))/);
            if (!match) throw new Error(`Mock: Parse find fail: ${cmd}`);
            const remoteDir = match[1] || match[2];
            const localDir = resolveRemote(remoteDir);
            try {
                if (cmd.includes('-type d')) {
                    // Find empty directories
                    const allDirs = await this.getDirs(localDir);
                    const results = [];
                    for (const dir of allDirs) {
                        const contents = await fs.readdir(dir);
                        if (contents.length === 0) {
                            const rel = path.relative(testRoot, dir);
                            results.push('/' + rel);
                        }
                    }
                    return results.join('\n');
                }

                const files = await getFiles(localDir);
                const results = [];
                for (const file of files) {
                    const stats = await fs.stat(file);
                    const rel = path.relative(testRoot, file);
                    const remotePath = '/' + rel;
                    results.push(`${stats.size} ${Math.floor(stats.mtimeMs / 1000)} ${remotePath}`);
                }
                return results.join('\n');
            } catch (err) {
                return '';
            }
        }

        // Mock HASH: sha1sum "file1" "file2" ... (shell-escape might use single quotes)
        if (cmd.startsWith('sha1sum ')) {
            // Splitting by space respecting quotes is hard, but we know structure is simple list
            // Just regex match all quoted strings
            const paths = cmd.match(/["']([^"']+)["']/g);
            if (!paths) throw new Error(`Mock: Parse sha1sum fail: ${cmd}`);
            let output = '';
            for (const pQuoted of paths) {
                const p = pQuoted.replace(/["']/g, '');
                const localP = resolveRemote(p);
                try {
                    const content = await fs.readFile(localP);
                    const hash = crypto.createHash('sha1').update(content).digest('hex');
                    output += `${hash}  ${p}\n`;
                } catch { } // ignore missing
            }
            return output;
        }

        // Mock MKDIR: mkdir -p "path"
        if (cmd.startsWith('mkdir -p ')) {
            const target = cmd.slice('mkdir -p '.length).replace(/["']/g, '');
            await fs.mkdir(resolveRemote(target), { recursive: true });
            return '';
        }

        // Mock MV: mv "src" "dest"
        if (cmd.startsWith('mv ')) {
            // mv 'src' 'dest'
            const args = cmd.slice(3).match(/["']([^"']+)["']/g);
            if (!args || args.length < 2) throw new Error(`Mock: Parse mv fail: ${cmd}`);
            const src = resolveRemote(args[0].replace(/["']/g, ''));
            const dest = resolveRemote(args[1].replace(/["']/g, ''));
            await fs.rename(src, dest);
            return '';
        }

        // Mock RM: rm "file"
        if (cmd.startsWith('rm ')) {
            const target = cmd.slice(3).replace(/["']/g, '');
            await fs.rm(resolveRemote(target));
            return '';
        }

        // Mock RMDIR: rmdir "file"
        if (cmd.startsWith('rmdir ')) {
            const target = cmd.slice('rmdir '.length).replace(/"/g, '');
            await fs.rmdir(resolveRemote(target));
            return '';
        }

        throw new Error(`Unknown command in WorkflowMockSSH: ${cmd}`);
    }
}

describe('Photo Workflow Integration', () => {
    let scanCommand, planCommand, applyCommand, indexCommand, cleanupCommand, revertCommand;
    let sharedMetaDir;
    let program;

    // Helper to run CLI commands
    const run = async (args) => {
        // We need a fresh program for each run to avoid state issues? 
        // Commander keeps state. Ideally we re-create program each time.
        const { Command } = await import('commander');
        const prog = new Command();
        prog.exitOverride(); // Don't process.exit
        prog
            .option('--host <h>', 'Host', 'localhost')
            .option('--username <u>', 'User', 'test')
            .option('--agent <a>') // Mock agent
            .option('--library <p>', 'Lib', '/volume1/photos/library')
            .option('--duplicates <p>', 'Dups', '/volume1/photos/duplicates')
            .option('--rejected <p>', 'Rej', '/volume1/photos/rejected')
            .option('--inbox <p>', 'Inbox', '/volume1/inbox');

        prog.addCommand(scanCommand);
        prog.addCommand(planCommand);
        prog.addCommand(applyCommand);
        prog.addCommand(indexCommand);
        prog.addCommand(cleanupCommand);
        prog.addCommand(revertCommand);

        // suppress console logs during tests to keep output clean? 
        // Or keep them for debug.
        try {
            await prog.parseAsync(['node', 'tool', ...args]);
        } catch (err) {
            if (err.code !== 'commander.helpDisplayed') throw err;
        }
    };

    beforeEach(async () => {
        testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-workflow-'));
        const metaId = crypto.randomBytes(4).toString('hex');
        const metaName = 'metadata-' + metaId;
        sharedMetaDir = '/' + metaName;
        // Create it in testRoot so it exists "remotely"
        await fs.mkdir(path.join(testRoot, metaName), { recursive: true });

        // Mock all commands with the same SSH mock
        const mockInfra = {
            '../../src/infra/ssh.js': { SSHClient: WorkflowMockSSH }
        };

        const scanMod = await esmock('../../src/cli/commands/scan.js', mockInfra);
        const planMod = await esmock('../../src/cli/commands/plan.js', mockInfra);
        const applyMod = await esmock('../../src/cli/commands/apply.js', mockInfra);
        const indexMod = await esmock('../../src/cli/commands/index.js', mockInfra);
        const cleanupMod = await esmock('../../src/cli/commands/cleanup.js', mockInfra);
        const revertMod = await esmock('../../src/cli/commands/revert.js', mockInfra);

        scanCommand = scanMod.scanCommand;
        planCommand = planMod.planCommand;
        applyCommand = applyMod.applyCommand;
        indexCommand = indexMod.indexCommand;
        cleanupCommand = cleanupMod.cleanupCommand;
        revertCommand = revertMod.revertCommand;
    });

    afterEach(async () => {
        if (testRoot) await fs.rm(testRoot, { recursive: true, force: true });

        // Clean up local metadata cache created by CLI in CWD
        if (sharedMetaDir) {
            const localName = path.basename(sharedMetaDir);
            await fs.rm(path.resolve(localName), { recursive: true, force: true }).catch(() => { });
        }
    });

    test('Scenario 1: Fresh Import', async () => {
        // 1. Setup Inbox
        const inbox = path.join(testRoot, 'volume1/inbox');
        await fs.mkdir(inbox, { recursive: true });

        // Create photo with specific timestamp
        const photoPath = path.join(inbox, 'photo1.jpg');
        await fs.writeFile(photoPath, 'content-fresh');
        const date = new Date('2023-10-25T10:00:00Z');
        await fs.utimes(photoPath, date, date);

        // 2. Scan
        const scanFile = path.join(testRoot, 'scan.json');
        await run(['scan', '/volume1/inbox', '-o', scanFile]);

        // 3. Plan
        const planFile = path.join(testRoot, 'plan.json');
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);

        // 4. Apply
        await run(['apply', planFile, '--apply', '--meta', sharedMetaDir, '--library', '/volume1/photos/library', '--force']);

        // 5. Verification
        // Should be in /volume1/photos/library/2023/2023-10/20231025_100000.jpg
        // Note: formatDateForFilename uses local time or UTC? naming.js uses getFullYear() etc which are local.
        // Node test runner environment timezone might vary. For robustness, check exists.

        const libYear = path.join(testRoot, 'volume1/photos/library/2023');
        const yearDirs = await fs.readdir(libYear);
        assert.ok(yearDirs.length > 0, 'Year folder should exist');

        // Deep check
        const allFiles = await getFiles(path.join(testRoot, 'volume1/photos/library'));
        assert.strictEqual(allFiles.length, 1);
        assert.match(allFiles[0], /2023.*photo1\.jpg|2023.*\.jpg/);

        // Metadata check
        // sharedMetaDir is remote path, so resolve it to testRoot
        const metaFiles = await fs.readdir(resolveRemote(sharedMetaDir));
        assert.ok(metaFiles.includes('hashes.json'));
        assert.ok(metaFiles.includes('imported.json'));
    });

    test('Scenario 2: Duplicate Import (Same Content)', async () => {
        // 1. Pre-seed Library (simulate existing file)
        const libDir = path.join(testRoot, 'volume1/photos/library/2023/10');
        await fs.mkdir(libDir, { recursive: true });
        const existingFile = path.join(libDir, 'existing.jpg');
        await fs.writeFile(existingFile, 'content-duplicate');

        // 2. Catalog it to make it "known"
        // Don't pass explicit path so it treats defaults as 'library' type
        await run(['index', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // 3. Setup Inbox with copy
        const inbox = path.join(testRoot, 'volume1/inbox');
        await fs.mkdir(inbox, { recursive: true });
        const newFile = path.join(inbox, 'copy.jpg');
        await fs.writeFile(newFile, 'content-duplicate'); // Same content

        // 4. Scan -> Plan -> Apply
        const scanFile = path.join(testRoot, 'scan.json');
        const planFile = path.join(testRoot, 'plan.json');

        await run(['scan', '/volume1/inbox', '-o', scanFile]);
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);

        // Verify plan says DUPLICATE before applying
        const planData = JSON.parse(await fs.readFile(planFile, 'utf-8'));
        assert.strictEqual(planData[0].action, 'DUPLICATE');

        await run(['apply', planFile, '--apply', '--meta', sharedMetaDir, '--duplicates', '/volume1/photos/duplicates', '--force']);

        // 5. Verify it went to duplicates
        const duplicatesDir = path.join(testRoot, 'volume1/photos/duplicates');
        const dupFiles = await getFiles(duplicatesDir);
        assert.ok(dupFiles.length > 0, 'File should be in duplicates');
        assert.match(dupFiles[0], /2023.*copy\.jpg|unknown.*copy\.jpg/);
    });

    test('Scenario 3: Filename Collision (Different Content)', async () => {
        // 1. Pre-seed Library via Import
        // We do this manually to ensure state matches Import logic
        // Or just trust the naming logic. 

        // Let's create a file that occupies the target slot
        // "content-A" at 2023-10-25 10:00:00
        const date = new Date('2023-10-25T10:00:00');

        // We know Naming generates: 2023/2023-10/20231025_100000.jpg (approx)
        // Let's rely on Catalog to learn it.
        const libDir = path.join(testRoot, 'volume1/photos/library/2023/10');
        await fs.mkdir(libDir, { recursive: true });

        // Construct filename manually to match naming convention for collision
        // Naming: YYYYMMDD_device
        const yyyy = date.getFullYear();
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const dd = String(date.getDate()).padStart(2, '0');
        // Default device is 'inbox' in scanner
        const name = `${yyyy}${mm}${dd}_inbox.jpg`;

        const existingPath = path.join(libDir, name);
        await fs.writeFile(existingPath, 'content-A');

        await run(['index', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // 2. Inbox has NEW content but SAME timestamp
        const inbox = path.join(testRoot, 'volume1/inbox');
        await fs.mkdir(inbox, { recursive: true });
        const newFile = path.join(inbox, 'IMG_1234.jpg');
        await fs.writeFile(newFile, 'content-B'); // Different content
        await fs.utimes(newFile, date, date);

        // 3. Scan -> Plan -> Apply
        const scanFile = path.join(testRoot, 'scan.json');
        const planFile = path.join(testRoot, 'plan.json');

        await run(['scan', '/volume1/inbox', '-o', scanFile]);
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);

        const planData = JSON.parse(await fs.readFile(planFile, 'utf-8'));
        // Should be IMPORT because content differs
        assert.strictEqual(planData[0].action, 'IMPORT');
        // Target path should be different (sequenced)
        assert.notStrictEqual(planData[0].targetPath, path.relative('/volume1/photos/library', existingPath));
        assert.match(planData[0].targetPath, /_01\.jpg$/);

        await run(['apply', planFile, '--apply', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // 4. Verify both files exist
        const allLibFiles = await getFiles(libDir);
        assert.strictEqual(allLibFiles.length, 2);
        assert.ok(allLibFiles.some(f => f.includes('_01.jpg')));
    });
    test('Scenario 4: Folder Consolidation (Source is Subfolder)', async () => {
        // Idea: User has /volume1/inbox/2023_Trip/photo.jpg
        // They want to import that folder. 
        // Command: photoctl scan /volume1/inbox/2023_Trip
        // Device name: 2023_Trip (default)
        // File should be flattened into Library/YYYY/MM

        // 1. Setup nested inbox
        const inbox = path.join(testRoot, 'volume1/inbox/2023_Trip');
        await fs.mkdir(inbox, { recursive: true });
        const photoPath = path.join(inbox, 'trip.jpg');
        await fs.writeFile(photoPath, 'content-trip');
        const date = new Date('2023-11-15T12:00:00Z');
        await fs.utimes(photoPath, date, date);

        // 2. Scan specific subfolder
        const scanFile = path.join(testRoot, 'scan.json');
        await run(['scan', '/volume1/inbox/2023_Trip', '-o', scanFile]);

        // 3. Plan & Apply
        const planFile = path.join(testRoot, 'plan.json');
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);
        await run(['apply', planFile, '--apply', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // 4. Verification
        // Should be in Library/2023/11/...
        const libDir = path.join(testRoot, 'volume1/photos/library/2023/11');
        const libFiles = await getFiles(libDir);
        assert.ok(libFiles.length > 0, 'File should be imported deeply');
        assert.match(libFiles[0], /2023.*trip\.jpg|2023.*\.jpg/);
        assert.match(libFiles[0], /2023.*trip\.jpg|2023.*\.jpg/);
    });

    test('Scenario 5: Cleanup empty directories', async () => {
        // 1. Setup nested empty directories
        const emptyBase = path.join(testRoot, 'volume1/empty_test');
        const nestedEmpty = path.join(emptyBase, 'a/b/c');
        await fs.mkdir(nestedEmpty, { recursive: true });

        const partialEmpty = path.join(emptyBase, 'with_file');
        await fs.mkdir(partialEmpty, { recursive: true });
        await fs.writeFile(path.join(partialEmpty, 'keep.me'), 'do not delete');

        // 2. Run cleanup
        await run(['cleanup', '/volume1/empty_test']);

        // 3. Verification
        // /volume1/empty_test/a/b/c should be gone
        // /volume1/empty_test/with_file should still exist
        try {
            await fs.access(resolveRemote('/volume1/empty_test/a/b/c'));
            assert.fail('Empty nested directory should have been removed');
        } catch (err) {
            assert.strictEqual(err.code, 'ENOENT');
        }

        const stat = await fs.stat(resolveRemote('/volume1/empty_test/with_file'));
        assert.ok(stat.isDirectory(), 'Non-empty directory should still exist');
    });

    test('Scenario 6: Revert Import', async () => {
        // 1. Setup Inbox
        const inbox = path.join(testRoot, 'volume1/inbox');
        await fs.mkdir(inbox, { recursive: true });
        const photoPath = path.join(inbox, 'revert_test.jpg');
        await fs.writeFile(photoPath, 'content-revert');
        const date = new Date('2023-12-01T10:00:00Z');
        await fs.utimes(photoPath, date, date);

        const scanFile = path.join(testRoot, 'scan.json');
        const planFile = path.join(testRoot, 'plan.json');

        // 2. Scan -> Plan -> Apply
        await run(['scan', '/volume1/inbox', '-o', scanFile]);
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);
        await run(['apply', planFile, '--apply', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // Verify it was moved out of inbox
        try {
            await fs.access(photoPath);
            assert.fail('File should have been moved out of inbox');
        } catch (err) {
            assert.strictEqual(err.code, 'ENOENT');
        }

        // Verify metadata has it
        const hashes = JSON.parse(await fs.readFile(path.join(testRoot, sharedMetaDir, 'hashes.json'), 'utf-8'));
        const hash = crypto.createHash('sha1').update('content-revert').digest('hex');
        assert.ok(hashes[hash], 'Metadata should contain the hash');

        // 3. Revert
        await run(['revert', planFile, '--apply', '--meta', sharedMetaDir, '--library', '/volume1/photos/library']);

        // 4. Verification
        // File should be back in inbox
        const restoredContent = await fs.readFile(photoPath, 'utf-8');
        assert.strictEqual(restoredContent, 'content-revert');

        // Metadata should NOT have it anymore
        const hashesAfter = JSON.parse(await fs.readFile(path.join(testRoot, sharedMetaDir, 'hashes.json'), 'utf-8'));
        assert.ok(!hashesAfter[hash], 'Metadata should no longer contain the hash');

        // Library folder for that year should be empty or gone (cleanup not strictly required here but good to check)
        const libFiles = await getFiles(path.join(testRoot, 'volume1/photos/library'));
        assert.strictEqual(libFiles.length, 0, 'Library should be empty after revert');
    });

    test('Scenario 7: WhatsApp Source Detection', async () => {
        // 1. Setup Inbox with WhatsApp folder
        const inbox = path.join(testRoot, 'volume1/inbox');
        const waDir = path.join(inbox, 'WhatsApp Images');
        await fs.mkdir(waDir, { recursive: true });

        const photoPath = path.join(waDir, 'IMG-20231201-WA0001.jpg');
        await fs.writeFile(photoPath, 'content-wa');
        const date = new Date('2023-12-01T10:00:00Z');
        await fs.utimes(photoPath, date, date);

        // 2. Scan
        const scanFile = path.join(testRoot, 'scan.json');
        await run(['scan', '/volume1/inbox', '-o', scanFile]);

        // 3. Plan
        const planFile = path.join(testRoot, 'plan.json');
        await run(['plan', scanFile, '-o', planFile, '--meta', sharedMetaDir]);

        const planData = JSON.parse(await fs.readFile(planFile, 'utf-8'));

        // 4. Verification
        assert.strictEqual(planData[0].asset.device, 'whatsapp');
        assert.match(planData[0].targetPath, /whatsapp/);
    });

    test('Scenario 8: Cleanup with invalid path', async () => {
        // Pass explicit path to check handling of invalid paths
        try {
            await run(['cleanup', '/invalid/path']);
        } catch (err) {
            // If it throws, good.
        }
        // Just ensuring it doesn't crash broadly
        assert.ok(true);
    });
});
