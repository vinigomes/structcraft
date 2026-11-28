#!/usr/bin/env node
import { createRegistry } from '../core/commands/index.js';
import { runCli } from './program.js';

const exitCode = await runCli(createRegistry(), process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
});

process.exitCode = exitCode;
