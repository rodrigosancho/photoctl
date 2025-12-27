import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

export const DEFAULT_META_PATH = 'metadata';

export async function loadMetadata(remoteBaseDir, ssh = null) {
    // Usar el nombre de la carpeta remota como nombre local para la caché
    // Prefix with tmp/ to avoid polluting root
    const localBaseDir = path.join('tmp', path.basename(remoteBaseDir) || DEFAULT_META_PATH);

    // Si hay SSH, intentamos descargar los metadatos del NAS al directorio local fijo 'metadata'
    if (ssh) {
        await fs.mkdir(localBaseDir, { recursive: true });
        for (const file of ['hashes.json', 'imported.json']) {
            const remotePath = path.posix.join(remoteBaseDir, file);
            const localPath = path.join(localBaseDir, file);
            try {
                process.stdout.write(`Downloading ${file} from NAS... `);
                await ssh.downloadFile(localPath, remotePath);
                process.stdout.write('Done\n');
            } catch (e) {
                // If cat fails, it might be because file doesn't exist.
                // Our downloadFile throws on error code != 0.
                process.stdout.write('Not found on NAS (starting fresh)\n');
            }
        }
    }

    const hashesPath = path.join(localBaseDir, 'hashes.json');
    const importedPath = path.join(localBaseDir, 'imported.json');

    let hashes = {};
    let imported = [];

    try {
        const data = await fs.readFile(hashesPath, 'utf-8');
        hashes = JSON.parse(data);
    } catch (err) {
        // Silently continue if newly created
    }

    try {
        const data = await fs.readFile(importedPath, 'utf-8');
        imported = JSON.parse(data);
    } catch (err) {
        // Silently continue if newly created
    }

    return { hashes, imported, _remoteMetaDir: remoteBaseDir };
}

export async function saveMetadata(remoteBaseDir, store, ssh = null) {
    const localBaseDir = path.join('tmp', path.basename(remoteBaseDir) || DEFAULT_META_PATH);

    await fs.mkdir(localBaseDir, { recursive: true });

    // Guardar siempre localmente primero
    await fs.writeFile(
        path.join(localBaseDir, 'hashes.json'),
        JSON.stringify(store.hashes, null, 2)
    );

    await fs.writeFile(
        path.join(localBaseDir, 'imported.json'),
        JSON.stringify(store.imported, null, 2)
    );

    if (ssh) {
        console.log(`Uploading metadata to NAS (${remoteBaseDir})...`);
        await ssh.exec(`mkdir -p "${remoteBaseDir}"`);
        for (const file of ['hashes.json', 'imported.json']) {
            const remotePath = path.posix.join(remoteBaseDir, file);
            const localPath = path.join(localBaseDir, file);
            await ssh.uploadFile(localPath, remotePath);
        }
    }
}