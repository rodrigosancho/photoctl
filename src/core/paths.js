export const resolveRemotePath = (rawPath, nasRoot, username) => {
    let joined = rawPath;

    // 1. Resolve against NAS_ROOT if provided
    if (!rawPath) joined = nasRoot;
    else if (rawPath.startsWith('/')) joined = rawPath; // Absolute path stays absolute
    else if (!nasRoot) joined = rawPath; // No root, keep relative
    else joined = `${nasRoot}/${rawPath}`; // Join with root

    // 2. Normalize separators (deduplicate slashes)
    joined = joined.replace(/\/+/g, '/');

    // 3. Ensure absolute path (relative to user home if needed)
    // Only applies if the path is STILL not absolute after step 1
    if (!joined.startsWith('/')) {
        // Safe expansion of ~
        if (joined.startsWith('~/')) {
            joined = joined.substring(2);
        } else if (joined === '~') {
            joined = '';
        }

        const home = `/home/${username}`;

        // Heuristic: If the path starts with "username/", the user likely confused
        // relative path with "path from home root".
        if (joined.startsWith(`${username}/`) || joined === username) {
            console.log(`[ResolutionFix] Stripping redundant username prefix from '${joined}'`);
            joined = joined.substring(username.length).replace(/^\/+/, '');
        }

        joined = `${home}/${joined}`.replace(/\/+/g, '/');
    }

    return joined;
};
