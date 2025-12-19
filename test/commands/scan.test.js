import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert';
import esmock from 'esmock';

describe('Scan Command', () => {
    let scanCommand;
    let fsMock;
    let sshClientMockInstance;
    let scannerMockInstance;

    beforeEach(async () => {
        fsMock = {
            writeFile: mock.fn(async () => { })
        };

        sshClientMockInstance = {
            connect: mock.fn(async () => { }),
            disconnect: mock.fn(async () => { })
        };

        scannerMockInstance = {
            scanDirectory: mock.fn(async () => [])
        };

        // Import the command under test with mocks
        const module = await esmock('../../src/cli/commands/scan.js', {
            'fs/promises': fsMock,
            '../../src/infra/ssh.js': {
                SSHClient: class MockSSHClient {
                    constructor() { return sshClientMockInstance; }
                }
            },
            '../../src/infra/scanner.js': {
                Scanner: class MockScanner {
                    constructor() { return scannerMockInstance; }
                }
            }
        });
        scanCommand = module.scanCommand;
    });

    test('should fail if no host/username provided', async () => {
        const exitMock = mock.method(process, 'exit', () => { throw new Error('process.exit called'); });
        const consoleErrorMock = mock.method(console, 'error', () => { });

        try {
            // we need to set parent opts manually or simulate env
            // The command checks parentOpts.
            // When running standalone here, it might be tricky to inject parent opts without a parent command.

            // NOTE: Commander commands look up parent for opts. 
            // We can try to attach it to a dummy parent.
            const { Command } = await import('commander');
            const program = new Command();
            program.option('--host <h>').option('--username <u>');
            program.addCommand(scanCommand);

            await program.parseAsync(['node', 'tool', 'scan', '/remote/path', '-o', 'output.json']);
            assert.fail('Should have exited');
        } catch (err) {
            assert.match(err.message, /process.exit called/);
            assert.strictEqual(exitMock.mock.calls[0].arguments[0], 1);
        } finally {
            exitMock.mock.restore();
            consoleErrorMock.mock.restore();
        }
    });

    test('should scan and save output successfully', async () => {
        const fakeAssets = [{ path: 'img1.jpg' }, { path: 'img2.jpg' }];
        scannerMockInstance.scanDirectory.mock.mockImplementation(async () => fakeAssets);

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--password <p>').option('--privateKey <k>');
        program.addCommand(scanCommand);

        const argv = [
            'node', 'tool',
            '--host', 'example.com',
            '--username', 'user',
            'scan',
            '/remote/path',
            '-o', 'output.json'
        ];

        await program.parseAsync(argv);

        // Verify calls
        assert.strictEqual(sshClientMockInstance.connect.mock.callCount(), 1);
        const connectArgs = sshClientMockInstance.connect.mock.calls[0].arguments[0];
        assert.strictEqual(connectArgs.host, 'example.com');
        assert.strictEqual(connectArgs.username, 'user');

        assert.strictEqual(scannerMockInstance.scanDirectory.mock.callCount(), 1);
        assert.deepStrictEqual(scannerMockInstance.scanDirectory.mock.calls[0].arguments, ['/remote/path', 'path']);

        assert.strictEqual(fsMock.writeFile.mock.callCount(), 1);
        assert.strictEqual(fsMock.writeFile.mock.calls[0].arguments[0], 'output.json');
        assert.deepStrictEqual(JSON.parse(fsMock.writeFile.mock.calls[0].arguments[1]), fakeAssets);

        assert.strictEqual(sshClientMockInstance.disconnect.mock.callCount(), 1);
    });
});
