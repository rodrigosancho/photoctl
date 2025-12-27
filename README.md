# Photos Organizer (photoctl)

A CLI tool designed to manage and organize photos on a NAS via SSH. It follows a **Scan -> Plan -> Apply** workflow to ensure safety and predictability.

## Features

- **Progress tracking**: Real-time progress bars for hashing, EXIF extraction, and file operations.
- **Smart Sourcing**: Automatically identifies 'source' via WhatsApp folders, EXIF camera models (normalized), or folder names.
- **Remote Metadata**: Metadata is stored directly on the NAS as JSON (sibling to your library and inbox) to act as a source of truth.
- **Scan**: Scans a remote directory for media files.
- **Plan**: Hashes files on the NAS, checks for duplicates against the remote index, and generates an action plan.
- **Apply**: Executes the plan (moves files, updates remote metadata). Supports a dry-run mode by default.
- **Security**: Robust path sanitization and safer execution of SSH commands to prevent injection.
- **Performance**: Optimized execution grouping moves by folder and using batch concurrency to efficiently use network/CPU without saturation.

## Setup

1.  **Install dependencies**:
    ```bash
    npm install
    # or
    npm ci
    ```

2.  **Environment Variables**:
    Create a `.env` file with your connection details.
    
    ```bash
    # SSH Connection
    SSH_HOST=your-nas-ip
    SSH_USERNAME=your-username
    # Recommended: use private key
    SSH_PRIVATE_KEY=/Users/your-user/.ssh/id_rsa
    # Optional: SSH_PASSWORD=secret
    
    # NAS Paths (Relative to NAS_ROOT or Absolute)
    NAS_ROOT=/volume1/photos
    LIBRARY_PATH=library
    DUPLICATES_PATH=duplicates
    REJECTED_PATH=rejected
    INBOX_PATH=inbox
    ```

## Usage

A wrapper script `photoctl.sh` is provided for easier execution as it pre-loads `.env`.

### 1. Index (Analysis & Initial Load)
Scans your existing library and inbox on the NAS, identifies camera models via EXIF, and initializes the remote metadata `hashes.json` and `imported.json`.

```bash
./photoctl.sh index [remotePath] [--rebuild]
```
*   **`[remotePath]`**: (Optional) Path to a specific folder. If omitted, it checks `LIBRARY_PATH` and `INBOX_PATH` from config.
*   **`--rebuild`**: (Optional) Ignore existing metadata and rebuild the index from scratch. This will re-hash and re-extract EXIF for all files.

### 2. Scan
Scans a specific folder on the remote server (e.g., your newest uploads in `inbox`) and outputs a list of assets to a JSON file locally.

```bash
./photoctl.sh scan <remotePath> -o scan.json
```
*   **`<remotePath>`**: Path on NAS to scan.
*   **`-o, --output <file>`**: (Required) Output JSON file path.
*   **`--device <name>`**: Override device name (fallback if no WhatsApp/EXIF is found).
*   **`--json`**: Output metadata in JSON format (implicit with `-o`).

### 3. Plan
Reads the scan result, calculates hashes on the NAS for the scanned files, checks for duplicates against the index, and creates an execution plan.

```bash
./photoctl.sh plan scan.json -o plan.json
```
*   **`<scanFile>`**: JSON scan result file.
*   **`-o, --output <file>`**: (Required) Output JSON plan file.
*   **`--meta <dir>`**: Metadata directory on NAS (defaults to 'metadata' sibling to root).

### 4. Apply
Executes the generated plan. By default, it runs in **dry-run** mode.

```bash
./photoctl.sh apply plan.json [--apply]
```
*   **`--apply`**: Actually execute commands (move/delete) and update remote metadata. Omit for dry-run.
*   **`--clean-metadata`**: Force clean/rewrite EXIF metadata for imported files (useful for fixing WhatsApp dates).
*   **`--force`**: Overwrite existing destination files if they exist (Dangerous). By default, the tool skips conflicting files.

### 5. Cleanup
Removes empty directories from a remote path recursively.

```bash
./photoctl.sh cleanup <remotePath> [--dry-run]
```
*   **`<remotePath>`**: Path on NAS to clean up.
*   **`--dry-run`**: Show what would be removed without deleting.

### 6. Revert
Reverts an import plan, moving files back to their original source paths and removing them from the metadata index.

```bash
./photoctl.sh revert <planFile> [--apply]
```
*   **`<planFile>`**: The original plan file used for import.
*   **`--apply`**: Actually execute moves. Omit for dry-run.

## Global Options
All commands accept these (overriding `.env`):
- `--host <host>`
- `--username <username>`
- `--password <password>`
- `--private-key <path>`
- `--root <path>`: Override `NAS_ROOT`.
- `--help`: Display help.

## Development

- **Run All Tests**: `npm test`
- **Coverage**: `npm run test:coverage` (Uses c8)
- **Unit Tests**: `npm run test:unit`
- **Integration Tests**: `npm run test:integration`
- **Linting**: `npm run lint`

## Project Structure
- `src/cli`: CLI commands and entry point.
- `src/core`: Core logic (Naming, LibraryController, Metadata management, Path resolution).
- `src/infra`: Adapters (SSHClient, Scanner with EXIF support, Hasher, Executor).
- `test/integration`: Comprehensive integration tests covering SSH mocks, workflows, and edge cases.
