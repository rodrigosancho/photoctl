// import { SSHClient } from './ssh.js';
import * as path from 'path';
import shell from 'shell-escape';

export class Executor {
    constructor(ssh, dryRun = true) {
        this.ssh = ssh;
        this.dryRun = dryRun;
    }

    async ensureDir(remotePath) {
        const cmd = `mkdir -p ${shell([remotePath])}`;
        if (this.dryRun) {
            console.log(`[DRY-RUN] ${cmd}`);
            return;
        }
        await this.ssh.exec(cmd);
    }

    async moveFile(src, dest, skipEnsureDir = false, force = false) {
        const destDir = path.dirname(dest);
        const safeSrc = shell([src]);
        const safeDest = shell([dest]);
        const safeDestDir = shell([destDir]);

        if (this.dryRun) {
            if (!skipEnsureDir) console.log(`[DRY-RUN] mkdir -p ${safeDestDir}`);
            if (!force) console.log(`[DRY-RUN] [ ! -f ${safeDest} ] || (echo "Destination exists" && exit 1)`);
            console.log(`[DRY-RUN] mv ${safeSrc} ${safeDest}`);
            return;
        }

        if (!skipEnsureDir) {
            await this.ssh.exec(`mkdir -p ${safeDestDir}`);
        }

        if (!force) {
            // Check existence atomically-ish
            try {
                // If file exists, exit 1
                await this.ssh.exec(`[ ! -f ${safeDest} ]`);
            } catch (e) {
                throw new Error(`Destination exists: ${dest}`);
            }
        }

        await this.ssh.exec(`mv ${safeSrc} ${safeDest}`);
    }

    async writeExifDate(target, date, forceClean = false) {
        if (!(date instanceof Date) || isNaN(date)) return;

        // format: YYYY:MM:DD HH:MM:SS
        const pad = (n) => String(n).padStart(2, '0');
        const dateStr = `${date.getFullYear()}:${pad(date.getMonth() + 1)}:${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

        // Estrategia:
        // 1. Limpiamos solo si se solicita (por ejemplo, para WhatsApp corrupto).
        // 2. Inyectamos las etiquetas de fecha esenciales.
        // 3. Sincronizamos la fecha del sistema de archivos (Filesystem).

        const safeTarget = shell([target]);
        const cleanCmd = `exiv2 rm ${safeTarget} 2>/dev/null || true`;

        // shell-escape handles array of args. exiv2 expects specific flags.
        // We can safely quote the values of the set commands.
        // But the whole command structure is strict.
        // exiv2 -M"set ..." file

        // Let's construct arguments for shell() carefully or manually quote just the complex parts?
        // simple quotes are safer.
        // shell-escape might wrap the whole -M arg in quotes which is what we want.

        // Using shell() for the whole command args list is safer but exiv2 syntax is tricky with spaces in values.
        // -M"set ..." -> shell(['-Mset ...']) -> '-Mset ...' (quoted single). 
        // exiv2 accepts single quotes? yes.

        const setCmds = [
            `-Mset Exif.Photo.DateTimeOriginal ${dateStr}`,
            `-Mset Exif.Image.DateTime ${dateStr}`,
            `-Mset Exif.Photo.DateTimeDigitized ${dateStr}`
        ];

        // We construct the command parts
        const writeArgs = ['exiv2', ...setCmds, target];
        // However, we want to append 2>/dev/null || true which is shell syntax, not arg.

        const writeCmd = `${shell(writeArgs)} 2>/dev/null || true`;

        if (this.dryRun) {
            if (forceClean) console.log(`[DRY-RUN] ${cleanCmd}`);
            console.log(`[DRY-RUN] ${writeCmd}`);
            return;
        }

        if (forceClean) {
            await this.ssh.exec(cleanCmd);
        }
        await this.ssh.exec(writeCmd);

        // Fallback garantizado: Sincronizamos la fecha de modificación del archivo
        await this.setFileTime(target, date);
    }

    async setFileTime(target, date) {
        if (!(date instanceof Date) || isNaN(date)) return;

        const pad = (n) => String(n).padStart(2, '0');
        const ts = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;

        // touch -t YYYYMMDDHHMM file
        const cmd = `touch -t ${ts} ${shell([target])}`;
        if (this.dryRun) {
            console.log(`[DRY-RUN] ${cmd}`);
            return;
        }
        await this.ssh.exec(cmd);
    }

    async deleteFile(target) {
        const cmd = `rm ${shell([target])}`;
        if (this.dryRun) {
            console.log(`[DRY-RUN] ${cmd}`);
            return;
        }
        if (target.trim() === '/' || target.trim().length < 5) {
            throw new Error(`Refusing to delete unsafe path: ${target}`);
        }
        await this.ssh.exec(cmd);
    }
}