import * as path from 'path';
import { formatDateForFilename, getLibraryFolder, generateSequenceFilename } from './naming.js';

export class LibraryController {
    constructor(store) {
        this.store = store;
        this.knownHashes = new Set(Object.keys(store.hashes));
        this.knownPaths = new Set();

        // Populate known paths from store to detect collisions
        for (const entry of Object.values(store.hashes)) {
            this.knownPaths.add(entry.finalPath);
        }
        // Also add imported entries
        for (const entry of store.imported) {
            this.knownPaths.add(entry.finalPath);
        }
    }

    planImport(asset) {
        // 1. Check duplicate by hash
        if (asset.hash && this.knownHashes.has(asset.hash)) {
            const existing = this.store.hashes[asset.hash];
            // Defensive check if existing record is valid
            const dirname = existing ? path.dirname(existing.finalPath) : 'unknown';
            return {
                asset,
                action: 'DUPLICATE',
                targetPath: `duplicates/${dirname}/${path.basename(asset.path)}`,
                reason: 'hash-exists'
            };
        }

        // 2. Generate target path
        let targetDate = asset.date;
        let folder;
        let filenameBase;

        if (targetDate) {
            folder = getLibraryFolder(targetDate);
            filenameBase = formatDateForFilename(targetDate);
        } else {
            folder = 'unknown-date';
            filenameBase = path.basename(asset.filename, path.extname(asset.filename));
        }

        const ext = path.extname(asset.filename).toLowerCase();

        // 3. Collision resolution
        let sequence = 0;
        let candidatePath = '';

        while (sequence < 1000) {
            const name = generateSequenceFilename(filenameBase, ext, sequence);
            candidatePath = path.join(folder, name);

            if (!this.knownPaths.has(candidatePath)) {
                break;
            }
            sequence++;
        }

        return {
            asset,
            action: 'IMPORT',
            targetPath: candidatePath,
            reason: 'new-file'
        };
    }

    markPathAsUsed(targetPath) {
        this.knownPaths.add(targetPath);
    }

    markHashAsUsed(hash) {
        if (hash) this.knownHashes.add(hash);
    }
}