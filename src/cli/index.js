#!/usr/bin/env node
import { Command } from 'commander';
import * as dotenv from 'dotenv';
import { scanCommand } from './commands/scan.js';
import { planCommand } from './commands/plan.js';
import { applyCommand } from './commands/apply.js';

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
    .option('--private-key <path>', 'SSH Private Key Path', process.env.SSH_PRIVATE_KEY);

program.addCommand(scanCommand);
program.addCommand(planCommand);
program.addCommand(applyCommand);

program.parse(process.argv);