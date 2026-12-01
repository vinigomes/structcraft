import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { CommandInputError, type CommandRegistry } from '../core/commands/index.js';
import { redactUrl } from '../core/security/redact.js';
import { stableStringify } from '../core/serialize.js';
import { TOOL_NAME, TOOL_VERSION } from '../core/version.js';

/** Comandos que gravam arquivos no workspace (modelo, relatório, baseline); os demais só leem. */
const WRITING_COMMANDS = new Set(['scan', 'report', 'baseline-save']);

/**
 * Dicas para o cliente MCP: o ChatGPT, por exemplo, pede confirmação a cada chamada de tool que
 * não se declara somente leitura.
 */
export function toolAnnotations(commandName: string) {
  const writes = WRITING_COMMANDS.has(commandName);
  return { readOnlyHint: !writes, destructiveHint: false, idempotentHint: true, openWorldHint: false };
}

/** Nome da tool MCP para um comando: `structcraft_<nome com _>`. */
export function toolName(commandName: string): string {
  return `${TOOL_NAME}_${commandName.replace(/-/g, '_')}`;
}

/** Cria o servidor MCP expondo cada comando do registro como uma tool. */
export function createMcpServer(registry: CommandRegistry, cwd: string): McpServer {
  const server = new McpServer(
    { name: TOOL_NAME, version: TOOL_VERSION },
    {
      instructions: [
        `StructCraft analisa a estrutura de código TypeScript/JavaScript. Workspace padrão: ${cwd}.`,
        'Sem "path", as tools analisam o workspace padrão; passe "path" (absoluto ou relativo a ele) para outro repo ou pasta.',
        'IDs de nó seguem "<repo>:<caminho>", ex.: "api:src/billing". Use structcraft_tree para descobrir IDs.',
        'Fluxo sugerido: structcraft_scan (visão geral) → structcraft_cycles e structcraft_rules_check (problemas) →',
        'structcraft_deps / structcraft_matrix (investigar) → structcraft_simulate (testar uma refatoração antes de propor).',
        'Cada chamada reanalisa o código; em workspaces grandes, rode structcraft_scan uma vez e passe "model" com o modelPath devolvido.',
      ].join(' '),
    },
  );

  for (const command of registry.list()) {
    server.registerTool(
      toolName(command.name),
      {
        title: command.name,
        description: command.summary,
        inputSchema: command.input,
        annotations: toolAnnotations(command.name),
      },
      async (args: unknown) => {
        try {
          const output = await registry.invoke(command.name, args, { cwd });
          return {
            content: [{ type: 'text' as const, text: stableStringify(output) }],
            structuredContent: output as Record<string, unknown>,
          };
        } catch (error) {
          const message =
            error instanceof CommandInputError || error instanceof Error ? error.message : String(error);
          return {
            isError: true,
            content: [{ type: 'text' as const, text: redactUrl(message) }],
          };
        }
      },
    );
  }
  return server;
}
