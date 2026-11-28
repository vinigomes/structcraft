import { createCommandsCommand } from './commands.js';
import { CommandRegistry } from './registry.js';
import { versionCommand } from './version.js';

export { CommandInputError, CommandRegistry, UnknownCommandError, describeCommand } from './registry.js';
export type { CommandContext, CommandDefinition } from './types.js';

/**
 * Monta o registro com todos os comandos da ferramenta.
 * Novo comando: crie o arquivo em core/commands/ e registre-o aqui.
 */
export function createRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registry.register(versionCommand);
  registry.register(createCommandsCommand(registry));
  return registry;
}
