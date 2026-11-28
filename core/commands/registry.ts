import { z } from 'zod';

import type { CommandContext, CommandDefinition } from './types.js';

const NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export class CommandInputError extends Error {
  constructor(
    public readonly command: string,
    public readonly issues: string[],
  ) {
    super(`Entrada inválida para "${command}": ${issues.join('; ')}`);
    this.name = 'CommandInputError';
  }
}

export class UnknownCommandError extends Error {
  constructor(public readonly command: string) {
    super(`Comando desconhecido: "${command}"`);
    this.name = 'UnknownCommandError';
  }
}

/**
 * Registro único de comandos. CLI, MCP e UI só conversam com o núcleo por aqui.
 * Valida entrada e saída com zod em toda invocação.
 */
export class CommandRegistry {
  private readonly commands = new Map<string, CommandDefinition>();

  register<I extends z.ZodObject, O extends z.ZodType>(command: CommandDefinition<I, O>): this {
    if (!NAME_PATTERN.test(command.name)) {
      throw new Error(`Nome de comando inválido (use kebab-case): "${command.name}"`);
    }
    if (this.commands.has(command.name)) {
      throw new Error(`Comando já registrado: "${command.name}"`);
    }
    // invoke() sempre valida a entrada com command.input antes de chamar run().
    this.commands.set(command.name, command);
    return this;
  }

  get(name: string): CommandDefinition {
    const command = this.commands.get(name);
    if (!command) throw new UnknownCommandError(name);
    return command;
  }

  /** Lista em ordem alfabética, para saída determinística. */
  list(): CommandDefinition[] {
    return [...this.commands.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async invoke(name: string, rawInput: unknown, ctx: CommandContext): Promise<unknown> {
    const command = this.get(name);
    const parsed = command.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new CommandInputError(
        name,
        parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`),
      );
    }
    const output: unknown = await command.run(parsed.data, ctx);
    // Saída fora do contrato é bug do comando, não do chamador.
    return command.output.parse(output);
  }
}

/** Descrição serializável de um comando (para `commands`, MCP e UI). */
export function describeCommand(command: CommandDefinition) {
  return {
    name: command.name,
    summary: command.summary,
    inputSchema: z.toJSONSchema(command.input),
  };
}
