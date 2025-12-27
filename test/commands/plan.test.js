import { test, describe, beforeEach, mock } from 'node:test';
import assert from 'node:assert';
import esmock from 'esmock';

describe('Plan Command', () => {
    let planCommand;
    let fsMock;
    let sshClientMockInstance;
    let hasherMockInstance;
    let libraryMockInstance;

    beforeEach(async () => {
        fsMock = {
            readFile: mock.fn(async () => '[]'),
            writeFile: mock.fn(async () => { })
        };

        sshClientMockInstance = {
            connect: mock.fn(async () => { }),
            disconnect: mock.fn(async () => { })
        };

        hasherMockInstance = {
            hashFiles: mock.fn(async () => new Map())
        };

        libraryMockInstance = {
            planImport: mock.fn(() => ({ action: 'IMPORT', targetPath: 'dest/img.jpg' })),
            markPathAsUsed: mock.fn(),
            markHashAsUsed: mock.fn()
        };

        // Import the command under test with mocks
        const module = await esmock('../../src/cli/commands/plan.js', {
            'fs/promises': fsMock,
            '../../src/infra/ssh.js': {
                SSHClient: class MockSSHClient {
                    constructor() { return sshClientMockInstance; }
                }
            },
            '../../src/infra/hasher.js': {
                Hasher: class MockHasher {
                    constructor() { return hasherMockInstance; }
                }
            },
            '../../src/core/library.js': {
                LibraryController: class MockLibraryController {
                    constructor() { return libraryMockInstance; }
                }
            },
            '../../src/core/metadata-manager.js': {
                MetadataManager: class MockMetadataManager {
                    constructor() {
                        this.hashes = {};
                        this.imported = [];
                    }
                    async load() { }
                    async save() { }
                    getAsset() { return null; }
                    setAsset() { }
                    addImported() { }
                }
            }
        });
        planCommand = module.planCommand;
    });

    test('should fail if no host/username provided', async () => {
        const exitMock = mock.method(process, 'exit', () => { throw new Error('process.exit called'); });
        const consoleErrorMock = mock.method(console, 'error', () => { });

        try {
            // Setup dummy parent
            const { Command } = await import('commander');
            const program = new Command();
            program.option('--host <h>').option('--username <u>');
            program.addCommand(planCommand);

            // Invoke without host/user
            await program.parseAsync(['node', 'tool', 'plan', 'scan.json', '-o', 'plan.json']);
            assert.fail('Should have exited');
        } catch (err) {
            assert.match(err.message, /process.exit called/);
        } finally {
            exitMock.mock.restore();
            consoleErrorMock.mock.restore();
        }
    });

    test('should generate plan and save output successfully', async () => {
        const fakeAssets = [{ path: '/vol/img1.jpg', sourcePath: '/vol/img1.jpg' }];
        fsMock.readFile.mock.mockImplementation(async () => JSON.stringify(fakeAssets));

        hasherMockInstance.hashFiles.mock.mockImplementation(async () => new Map([['/vol/img1.jpg', 'abc123hash']]));

        const { Command } = await import('commander');
        const program = new Command();
        program.option('--host <h>').option('--username <u>').option('--password <p>').option('--privateKey <k>');
        program.addCommand(planCommand);

        const argv = [
            'node', 'tool',
            '--host', 'example.com',
            '--username', 'user',
            'plan',
            'scan.json',
            '-o', 'plan.json'
        ];

        await program.parseAsync(argv);

        // Verify calls
        assert.strictEqual(fsMock.readFile.mock.callCount(), 1);
        assert.strictEqual(fsMock.readFile.mock.calls[0].arguments[0], 'scan.json');

        assert.strictEqual(sshClientMockInstance.connect.mock.callCount(), 1);
        assert.strictEqual(sshClientMockInstance.connect.mock.calls[0].arguments[0].host, 'example.com');

        assert.strictEqual(hasherMockInstance.hashFiles.mock.callCount(), 1);

        assert.strictEqual(libraryMockInstance.planImport.mock.callCount(), 1);
        const assetArg = libraryMockInstance.planImport.mock.calls[0].arguments[0];
        assert.strictEqual(assetArg.path, '/vol/img1.jpg');
        assert.strictEqual(assetArg.hash, 'abc123hash');

        assert.strictEqual(fsMock.writeFile.mock.callCount(), 1);
        assert.strictEqual(fsMock.writeFile.mock.calls[0].arguments[0], 'plan.json');

        const savedPlan = JSON.parse(fsMock.writeFile.mock.calls[0].arguments[1]);
        assert.strictEqual(savedPlan.length, 1);
        assert.strictEqual(savedPlan[0].action, 'IMPORT');

        assert.strictEqual(sshClientMockInstance.disconnect.mock.callCount(), 1);
    });
});
