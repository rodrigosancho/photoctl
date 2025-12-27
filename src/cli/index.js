#!/usr/bin/env node
import { Command } from 'commander';
import * as dotenv from 'dotenv';
import { scanCommand } from './commands/scan.js';
import { planCommand } from './commands/plan.js';
import { applyCommand } from './commands/apply.js';
import { indexCommand } from './commands/index.js';
import { cleanupCommand } from './commands/cleanup.js';
import { revertCommand } from './commands/revert.js';

dotenv.config();

const program = new Command();

program
    .name('photoctl')
    .description('CLI to manage photos on NAS via SSH')
    .version('1.0.0');

// Global connection options
program
    .option('--host <host>', 'SSH Host', process.env.SSH_HOST)
    .option('--username <username>', 'SSH Username', process.env.SSH_USERNAME)
    .option('--password <password>', 'SSH Password', process.env.SSH_PASSWORD)
    .option('--private-key <path>', 'SSH Private Key Path', process.env.SSH_PRIVATE_KEY)
    .option('--agent <path>', 'SSH Agent Socket Path', process.env.SSH_AUTH_SOCK)
    .option('--root <path>', 'Base path on NAS', process.env.NAS_ROOT || '')
    .option('--inbox <path>', 'Inbox path on NAS', process.env.INBOX_PATH || 'inbox')
    .option('--library <path>', 'Library path on NAS', process.env.LIBRARY_PATH || 'library')
    .option('--duplicates <path>', 'Duplicates path on NAS', process.env.DUPLICATES_PATH || 'duplicates')
    .option('--rejected <path>', 'Rejected path on NAS', process.env.REJECTED_PATH || 'rejected');

program.addCommand(scanCommand);
program.addCommand(planCommand);
program.addCommand(applyCommand);
program.addCommand(indexCommand);
program.addCommand(cleanupCommand);
program.addCommand(revertCommand);

program.parse(process.argv);