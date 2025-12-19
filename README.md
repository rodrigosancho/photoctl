# Photos Organizer (photoctl)

A CLI tool designed to manage and organize photos on a NAS via SSH. It follows a **Scan -> Plan -> Apply** workflow to ensure safe and predictable file operations.

## Features

- **Scan**: Scans a remote directory for media files.
- **Plan**: Hashes files, checks for duplicates against a metadata store, and generates an import/action plan.
- **Apply**: Executes the plan (moves files, updates metadata). Supports a dry-run mode.

## Setup

1.  **Install dependencies**:
    ```bash
    npm install
    ```

2.  **Environment Variables**:
    Create a `.env` file or export the following variables to avoid passing them as flags every time:

    ```bash
    SSH_HOST=your-nas-host
    SSH_USERNAME=your-username
    SSH_PASSWORD=optional-password
    SSH_PRIVATE_KEY=/path/to/private/key
    ```

## Usage

 The CLI entry point is `src/cli/index.js`. You might want to link it or map it to `photoctl`.

### 1. Scan
Scans a folder on the remote server and outputs a list of assets.

```bash
node src/cli/index.js scan /volume1/inbox/iphone -o scan.json
```

**Options**:
- `-o, --output <file>`: (Required) Output JSON file path.
- `--device <name>`: Override device name (default is folder name).

### 2. Plan
Reads the scan result, calculates hashes on the server, checks against the library metadata, and creates an execution plan.

```bash
node src/cli/index.js plan scan.json -o plan.json
```

**Options**:
- `-o, --output <file>`: (Required) Output JSON plan file.
- `--meta <dir>`: Metadata directory (default: `metadata`).

### 3. Apply
Executes the generated plan. By default, it runs in **dry-run** mode.

```bash
node src/cli/index.js apply plan.json --apply
```

**Options**:
- `--apply`: Actually execute commands (move/delete). Omit for dry-run.
- `--meta <dir>`: Metadata directory (must match the one used in `plan`).

### Global Options
All commands accept these if not set via environment variables:
- `--host <host>`
- `--username <username>`
- `--password <password>`
- `--private-key <path>`

## Development

This project uses `node:test` for testing and `esmock` for mocking ES modules.

### Running Tests

-   **Run All Tests**:
    ```bash
    npm test
    ```
-   **Run Unit Tests**:
    ```bash
    npm run test:unit
    ```
-   **Run Integration Tests**:
    ```bash
    npm run test:integration
    ```

### Project Structure

-   `src/cli`: CLI commands (`scan`, `plan`, `apply`) and entry point.
-   `src/core`: Core logic (`LibraryController`, `metadata`).
-   `src/infra`: Infrastructure adapters (`SSHClient`, `Scanner`, `Hasher`, `Executor`).
-   `test/`: Unit and integration tests.
