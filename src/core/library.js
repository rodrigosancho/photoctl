import * as path from 'path';
import { formatDateForFilename, getLibraryFolder, generateSequenceFilename } from './naming.js';

export class LibraryController {
    constructor(store) {
        this.store = store;
        // Un hash solo se considera duplicado si ya ha sido 'importado' oficialmente
        // a la librería organizada.
        this.knownHashes = new Set();
        for (const entry of store.imported) {
            if (entry.hash) {
                this.knownHashes.add(entry.hash);
            }
        }

        this.knownPaths = new Set();
        // Las rutas conocidas sirven para evitar colisiones de nombres (files con mismo nombre)
        for (const entry of Object.values(store.hashes)) {
            this.knownPaths.add(entry.finalPath);
        }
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
                targetPath: `${dirname}/${path.basename(asset.path)}`,
                reason: 'hash-exists'
            };
        }

        // 2. Generate target path
        let targetDate = asset.date;
        let folder;
        let filenameBase;
        const deviceSuffix = asset.device || 'unknown';

        const ext = path.extname(asset.filename).toLowerCase();

        let prefix = 'IMG_';
        if (['.mp4', '.mov', '.avi', '.mkv', '.3gp'].includes(ext)) {
            prefix = 'VID_';
        }

        if (targetDate) {
            folder = getLibraryFolder(targetDate);
            filenameBase = `${prefix}${formatDateForFilename(targetDate)}_${deviceSuffix}`;
        } else {
            folder = 'unknown-date';
            const originalName = path.basename(asset.filename, path.extname(asset.filename));
            filenameBase = `${originalName}_${deviceSuffix}`;
        }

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