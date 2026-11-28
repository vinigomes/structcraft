import { z } from 'zod';

import { computeExcess } from '../analysis/excess.js';
import { loadModel, modelField, pathField, structuralFilter } from './shared.js';
import { defineCommand } from './types.js';

export const excessCommand = defineCommand({
  name: 'excess',
  summary: 'Ranking de excesso de complexidade por pasta/repo (onde a estrutura mais dói)',
  input: z.object({
    path: pathField,
    model: modelField,
    limit: z.number().int().positive().default(20),
    all: z.boolean().default(false).describe('Inclui nós com excesso zero'),
  }),
  output: z.object({
    params: z.object({ width: z.number(), fanOut: z.number(), alpha: z.number() }),
    entries: z.array(
      z.object({
        node: z.string(),
        excess: z.number(),
        width: z.number(),
        internalEdges: z.number(),
        tangleRatio: z.number(),
        fanOutAvg: z.number(),
        parts: z.object({ width: z.number(), tangle: z.number(), fanOut: z.number() }),
      }),
    ),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const cfg = loaded.config.excess ?? {};
    const params = { width: cfg.width ?? 25, fanOut: cfg.fanOut ?? 10, alpha: cfg.alpha ?? 1 };
    const entries = computeExcess(loaded.hierarchy, params, structuralFilter(loaded.config))
      .filter((e) => input.all || e.excess > 0)
      .slice(0, input.limit);
    return Promise.resolve({ params, entries });
  },
  format: (o) =>
    o.entries.length === 0
      ? 'Nenhum excesso encontrado.'
      : o.entries
          .map(
            (e) =>
              `${e.excess.toFixed(2).padStart(8)}  ${e.node}  (largura ${e.width}, arestas ${e.internalEdges}, emaranhado ${Math.round(e.tangleRatio * 100)}%)`,
          )
          .join('\n'),
});
