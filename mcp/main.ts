#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createRegistry } from '../core/commands/index.js';
import { createMcpServer } from './server.js';

const server = createMcpServer(createRegistry(), process.cwd());
await server.connect(new StdioServerTransport());
