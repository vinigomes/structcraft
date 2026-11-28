import { z } from 'zod';

import { describeCommand, type CommandRegistry } from './registry.js';
import { defineCommand } from './types.js';

/** Lista os comandos do registro, com o schema de entrada de cada um. */
export function createCommandsCommand(registry: CommandRegistry) {
  return defineCommand({
    name: 'commands',
    summary: 'Lista os comandos disponíveis e seus schemas de entrada',
    input: z.object({}),
    output: z.object({
      commands: z.array(
        z.object({
          name: z.string(),
          summary: z.string(),
          inputSchema: z.record(z.string(), z.unknown()),
        }),
      ),
    }),
    run() {
      return Promise.resolve({ commands: registry.list().map(describeCommand) });
    },
    format: (out) => {
      const width = Math.max(...out.commands.map((c) => c.name.length));
      return out.commands.map((c) => `${c.name.padEnd(width)}  ${c.summary}`).join('\n');
    },
  });
}
