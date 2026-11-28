import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { CommandInputError, type CommandRegistry } from '../core/commands/index.js';
import { redactUrl } from '../core/security/redact.js';
import { stableStringify } from '../core/serialize.js';
import { TOOL_NAME, TOOL_VERSION } from '../core/version.js';

/** Nome da tool MCP para um comando: `structcraft_<nome com _>`. */
export function toolName(commandName: string): string {
  return `${TOOL_NAME}_${commandName.replace(/-/g, '_')}`;
}

/** Cria o servidor MCP expondo cada comando do registro como uma tool. */
export function createMcpServer(registry: CommandRegistry, cwd: string): McpServer {
  const server = new McpServer({ name: TOOL_NAME, version: TOOL_VERSION });

  for (const command of registry.list()) {
    server.registerTool(
      toolName(command.name),
      {
        title: command.name,
        description: command.summary,
        inputSchema: command.input,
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
