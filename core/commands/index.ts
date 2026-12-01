import { baselineSaveCommand, checkCommand } from './baseline.js';
import { createCommandsCommand } from './commands.js';
import { compareCommand } from './compare.js';
import { cyclesCommand } from './cycles.js';
import { depsCommand } from './deps.js';
import { excessCommand } from './excess.js';
import { historyCommand } from './history.js';
import { levelsCommand } from './levels.js';
import { matrixCommand } from './matrix.js';
import { mcpConfigCommand } from './mcp-config.js';
import { CommandRegistry } from './registry.js';
import { reportCommand } from './report.js';
import { rulesCheckCommand } from './rules-check.js';
import { scanCommand } from './scan.js';
import { simulateCommand } from './simulate.js';
import { treeCommand } from './tree.js';
import { versionCommand } from './version.js';

export { CommandInputError, CommandRegistry, UnknownCommandError, describeCommand } from './registry.js';
export type { CommandContext, CommandDefinition } from './types.js';

/**
 * Monta o registro com todos os comandos da ferramenta.
 * Novo comando: crie o arquivo em core/commands/ e registre-o aqui.
 */
export function createRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registry
    .register(versionCommand)
    .register(createCommandsCommand(registry))
    .register(scanCommand)
    .register(treeCommand)
    .register(depsCommand)
    .register(matrixCommand)
    .register(cyclesCommand)
    .register(levelsCommand)
    .register(excessCommand)
    .register(rulesCheckCommand)
    .register(simulateCommand)
    .register(baselineSaveCommand)
    .register(checkCommand)
    .register(historyCommand)
    .register(compareCommand)
    .register(reportCommand)
    .register(mcpConfigCommand);
  return registry;
}
