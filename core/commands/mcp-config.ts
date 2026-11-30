import { resolve } from 'node:path';

import { z } from 'zod';

import { loadWorkspace } from '../extract/workspace.js';
import { cliEntryPath } from '../paths.js';
import { pathField } from './shared.js';
import { defineCommand } from './types.js';

/** Gera a configuração do servidor MCP com os caminhos reais desta máquina (instalador ou repo). */
export const mcpConfigCommand = defineCommand({
  name: 'mcp-config',
  summary: 'Mostra como conectar o servidor MCP do StructCraft ao Claude Desktop ou ao Claude Code',
  input: z.object({
    path: pathField.describe('Pasta padrão das análises (repo ou workspace com structcraft.yml)'),
    name: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .default('structcraft')
      .describe('Nome do servidor na configuração'),
  }),
  output: z.object({
    workspace: z.string(),
    command: z.string(),
    args: z.array(z.string()),
    desktopConfig: z.string().describe('Trecho para claude_desktop_config.json'),
    claudeCode: z.string().describe('Comando para o Claude Code'),
  }),
  run(input, ctx) {
    const workspace = loadWorkspace(resolve(ctx.cwd, input.path)).rootDir;
    const command = process.execPath;
    const args = [cliEntryPath(), 'mcp', workspace];
    const desktopConfig = JSON.stringify({ mcpServers: { [input.name]: { command, args } } }, null, 2);
    const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
    const claudeCode = `claude mcp add ${input.name} -- ${[command, ...args].map(quote).join(' ')}`;
    return Promise.resolve({ workspace, command, args, desktopConfig, claudeCode });
  },
  format: (o) =>
    [
      `Servidor MCP do StructCraft para ${o.workspace}`,
      '',
      'Claude Desktop: Configurações → Desenvolvedor → Editar configuração, inclua dentro de "mcpServers":',
      '',
      o.desktopConfig,
      '',
      'Depois feche o Claude por completo e abra de novo.',
      '',
      'Claude Code:',
      `  ${o.claudeCode}`,
    ].join('\n'),
});
