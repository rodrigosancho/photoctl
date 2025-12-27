import * as path from 'path';
import exifr from 'exifr';
import shell from 'shell-escape';

export class Scanner {
    constructor(ssh) {
        this.ssh = ssh;
    }

    async scanDirectory(remotePath, deviceFallback) {
        try {
            // Check if directory exists first to avoid technical traces
            const safePath = shell([remotePath]);
            const exists = await this.ssh.exec(`[ -d ${safePath} ] && echo "yes" || echo "no"`).catch(() => "no");
            if (exists.trim() !== "yes") {
                throw new Error(`Directory not found: ${remotePath}`);
            }

            console.log(`Scanning ${remotePath}...`);
            // Find files and print size, timestamp, path
            // We use shell-escape for the path to avoid injection
            const output = await this.ssh.exec(`find ${safePath} -type f -name "*" -exec stat -c "%s %Y %n" {} +`);

            const lines = output.split('\n').filter(line => line.trim().length > 0);
            const assets = [];

            console.log(`Found ${lines.length} files. Extracting metadata...`);

            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                // Parse: size timestamp path
                const match = line.match(/^(\d+)\s+(\d+)\s+(.+)$/);
                if (match && match[1] && match[2] && match[3]) {
                    const size = parseInt(match[1], 10);
                    const timestamp = parseInt(match[2], 10);
                    const fullPath = match[3];

                    let relPath = fullPath;
                    if (fullPath.startsWith(remotePath)) {
                        relPath = fullPath.substring(remotePath.length);
                        if (relPath.startsWith('/')) relPath = relPath.substring(1);
                    }

                    // Determinar Source dinámico basado en la estructura de carpetas
                    // Pero ignorando carpetas que parecen años (4 dígitos)
                    let source = deviceFallback;
                    const pathParts = relPath.split('/').filter(p => !p.match(/^\d{4}$/));
                    if (pathParts.length > 1) {
                        // Si hay subcarpetas que no son años, usamos la primera como source
                        source = pathParts[0];
                    }

                    // WhatsApp check (prioridad alta)
                    const normalizedPath = fullPath.toLowerCase();
                    if (normalizedPath.split('/').some(p => p.includes('whatsapp'))) {
                        source = 'whatsapp';
                    }

                    // Determinar Date: 1. Nombre de archivo, 2. Modificación (stat)
                    let assetDate = new Date(timestamp * 1000);
                    let dateSource = 'stat';

                    const dateFromFilename = this._extractDateFromFilename(path.basename(fullPath));

                    if (dateFromFilename) {
                        assetDate = dateFromFilename;
                        dateSource = 'filename';
                    }

                    assets.push({
                        path: relPath,
                        sourcePath: fullPath,
                        device: source,
                        filename: path.basename(fullPath),
                        size: size,
                        date: assetDate,
                        dateSource: dateSource
                    });
                }
            }
            process.stdout.write('\n');
            return assets;

        } catch (err) {
            throw new Error(`Scan failed: ${err.message}`);
        }
    }

    _extractDateFromFilename(filename) {
        // Buscamos cualquier bloque de 8 dígitos que parezca una fecha (YYYYMMDD)
        const match = filename.match(/(\d{4})(\d{2})(\d{2})/);
        // O formato YYYY-MM-DD
        const match2 = filename.match(/(\d{4})-(\d{2})-(\d{2})/);

        const mArr = match || match2;

        if (mArr) {
            const y = parseInt(mArr[1]);
            const m = parseInt(mArr[2]) - 1;
            const d = parseInt(mArr[3]);

            if (y > 1990 && y < 2100 && m >= 0 && m < 12 && d > 0 && d <= 31) {
                // Forzamos las 12:00 en UTC para máxima estabilidad
                return new Date(Date.UTC(y, m, d, 12, 0, 0));
            }
        }
        return null;
    }

}