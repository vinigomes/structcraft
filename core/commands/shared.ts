import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { z } from 'zod';

import { Hierarchy, type EdgeFilter } from '../analysis/hierarchy.js';
import { scanWorkspace } from '../extract/scan.js';
import { loadWorkspace } from '../extract/workspace.js';
import type { StructcraftConfig } from '../model/config.js';
import type { Model } from '../model/types.js';
import type { AnalysisSource, CommandContext } from './types.js';

export const pathField = z
  .string()
  .default('.')
  .describe('Pasta do repo ou workspace (com structcraft.yml), ou o próprio structcraft.yml');

export const modelField = z
  .string()
  .optional()
  .describe('model.json salvo por "scan" (evita varrer de novo)');

export interface Loaded {
  model: Model;
  config: StructcraftConfig;
  hierarchy: Hierarchy;
  roots: Record<string, string>;
}

/** Carrega o modelo (de model.json ou varrendo) e a configuração do workspace. */
export function loadModel(input: { path: string; model?: string | undefined }, ctx: CommandContext): Loaded {
  if (ctx.source) return fromSource(ctx.source);
  const target = resolve(ctx.cwd, input.path);
  if (input.model) {
    const modelPath = resolve(ctx.cwd, input.model);
    if (!existsSync(modelPath)) throw new Error(`model.json não encontrado: ${input.model}`);
    const model = JSON.parse(readFileSync(modelPath, 'utf8')) as Model;
    if ((model as { schemaVersion?: unknown }).schemaVersion !== 1)
      throw new Error('model.json com schemaVersion incompatível');
    const workspace = loadWorkspace(target);
    const roots = Object.fromEntries(workspace.repos.map((r) => [r.name, r.dir]));
    return { model, config: workspace.config, hierarchy: new Hierarchy(model), roots };
  }
  const { model, workspace, roots } = scanWorkspace(target);
  return { model, config: workspace.config, hierarchy: new Hierarchy(model), roots };
}

/** Análise guardada: sem disco. As raízes só carregam os nomes dos repos (não há pasta). */
export function fromSource(source: AnalysisSource): Loaded {
  const { model, config } = source;
  const roots = Object.fromEntries(repoNames(model).map((name) => [name, '']));
  return { model, config, hierarchy: new Hierarchy(model), roots };
}

/** Nomes dos repos do modelo, em ordem estável. */
export function repoNames(model: Model): string[] {
  return model.nodes
    .filter((n) => n.kind === 'repo')
    .map((n) => n.name)
    .sort();
}

/** Filtro das análises estruturais (ciclos, níveis, excesso): type-only fica de fora por padrão. */
export function structuralFilter(config: StructcraftConfig): EdgeFilter {
  return { includeTypeOnly: config.analysis?.typeOnlyInCycles ?? false };
}

export function requireNode(loaded: Loaded, id: string): string {
  if (!loaded.hierarchy.get(id)) {
    const suggestions = [...loaded.hierarchy.nodes.keys()].filter((k) => k.includes(id)).slice(0, 5);
    const hint = suggestions.length > 0 ? ` Você quis dizer: ${suggestions.join(', ')}?` : '';
    throw new Error(`Nó não encontrado: "${id}".${hint}`);
  }
  return id;
}

export const aggregatedEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  weight: z.number(),
  kinds: z.array(z.string()),
});

export const locationSchema = z.object({ file: z.string(), line: z.number() });
