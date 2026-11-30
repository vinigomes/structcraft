#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createRegistry } from '../core/commands/index.js';
import { createMcpServer } from './server.js';

// Pasta padrão das análises: 1º argumento, STRUCTCRAFT_WORKSPACE ou a pasta atual.
// Clientes MCP (Claude Desktop etc.) iniciam o servidor numa pasta arbitrária, por isso o argumento.
const workspaceArg = process.argv[2] ?? process.env['STRUCTCRAFT_WORKSPACE'];
const cwd = workspaceArg ? resolve(workspaceArg) : process.cwd();
if (workspaceArg && !existsSync(cwd)) {
  process.stderr.write(`structcraft-mcp: pasta não encontrada: ${workspaceArg}\n`);
  process.exit(1);
}

const server = createMcpServer(createRegistry(), cwd);
await server.connect(new StdioServerTransport());
process.stderr.write(`structcraft-mcp: pronto, workspace padrão ${cwd}\n`);
