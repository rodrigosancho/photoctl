import * as path from 'path';

export class PlanExecutor {
    constructor(executor, metadataManager, logger = console) {
        this.executor = executor;
        this.metadataManager = metadataManager;
        this.logger = logger;
    }

    async execute(plans, options = {}) {
        const {
            isRevert = false,
            isDryRun = false,
            force = false,
            cleanMetadata = false,
            libraryRoot,
            duplicatesRoot,
            rejectedRoot
        } = options;

        // Group operations by directory to optimize mkdir
        const operationsByDir = new Map();
        const dirsToCleanup = new Set();
        const totalActions = plans.length;
        let currentAction = 0;
        const BATCH_SIZE = 5;

        for (const plan of plans) {
            const asset = plan.asset;
            const sourcePath = asset.sourcePath || asset.path;
            let destPath = null;

            if (plan.action === 'IMPORT') {
                if (plan.targetPath) destPath = path.posix.join(libraryRoot, plan.targetPath);
            } else if (plan.action === 'DUPLICATE') {
                if (plan.targetPath) destPath = path.posix.join(duplicatesRoot, plan.targetPath);
            } else if (plan.action === 'REJECT') {
                destPath = path.posix.join(rejectedRoot, plan.targetPath || path.basename(sourcePath));
            }

            if (destPath) {
                if (isRevert) {
                    // REVERT: Source is 'destPath', Target is original 'sourcePath'
                    const targetDir = path.dirname(sourcePath);
                    if (!operationsByDir.has(targetDir)) operationsByDir.set(targetDir, []);
                    operationsByDir.get(targetDir).push({ plan, from: destPath, to: sourcePath });
                    dirsToCleanup.add(path.dirname(destPath));
                } else {
                    // APPLY: Source is 'sourcePath', Target is 'destPath'
                    const targetDir = path.dirname(destPath);
                    if (!operationsByDir.has(targetDir)) operationsByDir.set(targetDir, []);
                    operationsByDir.get(targetDir).push({ plan, from: sourcePath, to: destPath });
                    dirsToCleanup.add(path.dirname(sourcePath));
                }
            } else if (plan.action === 'REPLACE') {
                this.logger.log(`REPLACE: ${sourcePath} (Not fully implemented yet)`);
            }
        }

        // Execute groups
        for (const [targetDir, ops] of operationsByDir) {
            await this.executor.ensureDir(targetDir);

            for (let i = 0; i < ops.length; i += BATCH_SIZE) {
                const batch = ops.slice(i, i + BATCH_SIZE);
                await Promise.all(batch.map(async (op) => {
                    currentAction++;
                    const { plan, from, to } = op;
                    const percent = Math.round((currentAction / totalActions) * 100);
                    const progressPrefix = `[${currentAction}/${totalActions}] (${percent}%)`;
                    const actionLabel = isRevert ? `REVERT ${plan.action}` : plan.action;

                    this.logger.log(`${progressPrefix} ${actionLabel}: ${from} -> ${to}`);

                    try {
                        const effectiveForce = isRevert ? true : force;
                        await this.executor.moveFile(from, to, true, effectiveForce);

                        // Metadata logic
                        const asset = plan.asset;
                        if (plan.action === 'IMPORT') {
                            if (isRevert) {
                                if (!isDryRun) {
                                    this.metadataManager.setAsset(asset.hash, undefined);
                                    if (this.metadataManager.hashes[asset.hash]) delete this.metadataManager.hashes[asset.hash]; // fallback if setAsset doesn't support del
                                    this.metadataManager.removeImported(asset.hash);
                                }
                            } else {
                                await this.executor.writeExifDate(to, new Date(asset.date), cleanMetadata);
                                if (!isDryRun) {
                                    const entry = {
                                        hash: asset.hash,
                                        finalPath: plan.targetPath,
                                        importedAt: new Date(),
                                        capturedAt: new Date(asset.date),
                                        source: asset.device
                                    };
                                    this.metadataManager.setAsset(asset.hash, entry);
                                    this.metadataManager.addImported(entry);
                                }
                            }
                        }
                    } catch (err) {
                        if (err.message.includes('Destination exists')) {
                            this.logger.error(`❌ SKIP: ${to} already exists.`);
                        } else {
                            this.logger.error(`Failed: ${err.message}`);
                        }
                    }
                }));
            }
        }

        // Cleanup
        if (!isDryRun) {
            this.logger.log('Cleaning up empty directories...');
            for (const dir of dirsToCleanup) {
                await this.executor.cleanupEmptyDirs(dir);
            }
            this.logger.log('Cleanup complete.');
        }
    }
}
