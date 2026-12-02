import type { z } from 'zod';

import type { Baseline } from '../analysis/findings.js';
import type { StructcraftConfig } from '../model/config.js';
import type { Model } from '../model/types.js';

/**
 * Análise já pronta (modelo + configuração + baseline do repo), vinda de um resultado guardado.
 * Com ela, os comandos não leem nem varrem o disco: é assim que o modo online responde
 * depois que o job de análise terminou e o código foi apagado.
 */
export interface AnalysisSource {
  model: Model;
  config: StructcraftConfig;
  /** Baseline versionado no repo (.structcraft/baseline.json), se havia. */
  baseline?: Baseline;
}

export interface CommandContext {
  /** Diretório de trabalho de quem invocou (CLI, MCP ou UI). */
  cwd: string;
  /** Se presente, os comandos usam esta análise em vez de `path`/`model` no disco. */
  source?: AnalysisSource;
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
