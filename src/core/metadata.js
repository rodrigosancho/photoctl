import * as fs from 'fs/promises';
import * as path from 'path';

export const DEFAULT_META_PATH = 'metadata';

export async function loadMetadata(baseDir) {
    const hashesPath = path.join(baseDir, 'hashes.json');
    const importedPath = path.join(baseDir, 'imported.json');

    let hashes = {};
    let imported = [];

    try {
        const data = await fs.readFile(hashesPath, 'utf-8');
        hashes = JSON.parse(data);
    } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`Warning: Could not read hashes.json: ${err.message}`);
    }

    try {
        const data = await fs.readFile(importedPath, 'utf-8');
        imported = JSON.parse(data);
    } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`Warning: Could not read imported.json: ${err.message}`);
    }

    return { hashes, imported };
}

export async function saveMetadata(baseDir, store) {
    await fs.mkdir(baseDir, { recursive: true });

    await fs.writeFile(
        path.join(baseDir, 'hashes.json'),
        JSON.stringify(store.hashes, null, 2)
    );

    await fs.writeFile(
        path.join(baseDir, 'imported.json'),
        JSON.stringify(store.imported, null, 2)
    );
}