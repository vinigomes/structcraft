import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Command } from 'commander';

import type { CommandRegistry } from '../core/commands/index.js';
import { createMcpServer } from '../mcp/server.js';
import type { CliIO } from './program.js';

/**
 * `structcraft mcp [pasta]`: servidor MCP via stdio. Existe também no CLI empacotado do app desktop,
 * então quem instalou pelo instalador consegue conectar o Claude sem clonar o repo.
 * Nada pode ir para stdout além do protocolo: mensagens vão para stderr.
 */
export function mcpSubcommand(
  io: CliIO,
  registry: CommandRegistry,
  setExit: (code: number) => void,
): Command {
  return new Command('mcp')
    .description('Inicia o servidor MCP (stdio) com a pasta padrão das análises; veja também "mcp-config"')
    .argument('[path]', 'pasta padrão das análises (padrão: .)')
    .action(async (path: string | undefined) => {
      const cwd = resolve(io.cwd, path ?? '.');
      if (!existsSync(cwd)) {
        io.stderr(`Erro: pasta não encontrada: ${path ?? '.'}\n`);
        setExit(1);
        return;
      }
      const server = createMcpServer(registry, cwd);
      await server.connect(new StdioServerTransport());
      io.stderr(`structcraft mcp: pronto, workspace padrão ${cwd}\n`);
      setExit(0);
    });
}
