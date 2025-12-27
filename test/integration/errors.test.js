import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import esmock from 'esmock';

// Mock SSH Client
class MockSSH {
    async connect() { }
    async disconnect() { }
    async exec(cmd) { return ''; }
}

describe('CLI Error Handling', () => {
    let testRoot;
    let applyCommand;
    let executor;

    beforeEach(async () => {
        testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-errors-'));
        const module = await esmock('../../src/cli/commands/apply.js', {
            '../../src/infra/ssh.js': { SSHClient: MockSSH }
        });
        applyCommand = module.applyCommand;

        // Executor direct test for unsafe delete
        const execMod = await esmock('../../src/infra/executor.js', {
            '../../src/infra/ssh.js': { SSHClient: MockSSH }
        });
        const { Executor } = execMod;
        executor = new Executor(new MockSSH(), false); // dryRunning=false
    });

    afterEach(async () => {
        if (testRoot) await fs.rm(testRoot, { recursive: true, force: true });
    });

    test('Apply: should fail if plan file does not exist', async () => {
        const originalExit = process.exit;
        let exitCode;
        process.exit = (code) => { exitCode = code; throw new Error('PROCESS_EXIT'); };

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(applyCommand);

        try {
            await program.parseAsync([
                'node', 'tool',
                '--host', 'localhost',
                '--username', 'test',
                'apply',
                'non-existent.json'
            ]);
        } catch (err) {
            if (err.message !== 'PROCESS_EXIT') throw err;
        } finally {
            process.exit = originalExit;
        }
        assert.strictEqual(exitCode, 1);
    });

    test('Apply: should fail if plan file is invalid JSON', async () => {
        const planPath = path.join(testRoot, 'bad.json');
        await fs.writeFile(planPath, '{ bad json');

        const originalExit = process.exit;
        let exitCode;
        process.exit = (code) => { exitCode = code; throw new Error('PROCESS_EXIT'); };

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--agent <a>').option('--library <p>');
        program.addCommand(applyCommand);

        try {
            await program.parseAsync([
                'node', 'tool',
                '--host', 'localhost',
                '--username', 'test',
                'apply',
                planPath
            ]);
        } catch (err) {
            if (err.message !== 'PROCESS_EXIT') throw err;
        } finally {
            process.exit = originalExit;
        }
        assert.strictEqual(exitCode, 1);
    });

    test('Executor: should refuse to delete unsafe paths', async () => {
        try {
            await executor.deleteFile('/');
            assert.fail('Should have thrown');
        } catch (err) {
            assert.match(err.message, /Refusing to delete unsafe path/);
        }

        try {
            await executor.deleteFile('/usr');
            assert.fail('Should have thrown');
        } catch (err) {
            assert.match(err.message, /Refusing to delete unsafe path/);
        }
    });
});
