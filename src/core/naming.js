export function formatDateForFilename(date) {
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(date.getUTCDate()).padStart(2, '0');
    return `${yyyy}${mm}${dd}`;
}

export function getLibraryFolder(date) {
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${yyyy}/${mm}`;
}

export function generateSequenceFilename(baseName, ext, sequence) {
    if (sequence <= 0) return `${baseName}${ext}`;
    const suffix = `_${String(sequence).padStart(2, '0')}`;
    return `${baseName}${suffix}${ext}`;
}