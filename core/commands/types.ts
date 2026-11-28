import type { z } from 'zod';

export interface CommandContext {
  /** Diretório de trabalho de quem invocou (CLI, MCP ou UI). */
  cwd: string;
}

export interface CommandDefinition<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  /** Nome em kebab-case; vira `structcraft <nome>` no CLI e `structcraft_<nome>` no MCP. */
  name: string;
  /** Uma linha, usada em listagens e no --help. */
  summary: string;
  input: I;
  output: O;
  run(input: z.infer<I>, ctx: CommandContext): Promise<z.infer<O>>;
  /** Saída legível para humanos no CLI (sem --json). Padrão: JSON. */
  format?(output: z.infer<O>): string;
  /** Código de saída do CLI a partir da saída (ex.: gate de CI). Padrão: 0. */
  exitCode?(output: z.infer<O>): number;
}

/** Ajuda de tipagem: preserva os tipos de entrada/saída de cada comando. */
export function defineCommand<I extends z.ZodObject, O extends z.ZodType>(
  def: CommandDefinition<I, O>,
): CommandDefinition<I, O> {
  return def;
}
