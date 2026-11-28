import { z } from 'zod';

import { allCycles } from '../analysis/cycles.js';
import {
  aggregatedEdgeSchema,
  loadModel,
  locationSchema,
  modelField,
  pathField,
  requireNode,
  structuralFilter,
} from './shared.js';
import { defineCommand } from './types.js';

export const cyclesCommand = defineCommand({
  name: 'cycles',
  summary: 'Ciclos (emaranhados) em todos os níveis, com sugestão de arestas para cortar',
  input: z.object({
    path: pathField,
    model: modelField,
    node: z.string().optional().describe('Limita a busca a este nó (padrão: tudo)'),
  }),
  output: z.object({
    cycles: z.array(
      z.object({
        parent: z.string(),
        members: z.array(z.string()),
        edges: z.array(aggregatedEdgeSchema),
        cut: z.array(aggregatedEdgeSchema.extend({ locations: z.array(locationSchema) })),
      }),
    ),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const h = loaded.hierarchy;
    const scope = input.node ? requireNode(loaded, input.node) : undefined;
    const strip = (e: { from: string; to: string; weight: number; kinds: string[] }) => ({
      from: e.from,
      to: e.to,
      weight: e.weight,
      kinds: e.kinds,
    });
    const cycles = allCycles(h, structuralFilter(loaded.config), scope).map((c) => ({
      parent: c.parent,
      members: c.members,
      edges: c.edges.map(strip),
      cut: c.cut.map((e) => ({
        ...strip(e),
        locations: e.edgeIndexes.flatMap((i) => h.model.edges[i]?.locations ?? []).slice(0, 10),
      })),
    }));
    return Promise.resolve({ cycles });
  },
  format: (o) => {
    if (o.cycles.length === 0) return 'Nenhum ciclo encontrado.';
    return o.cycles
      .map((c, i) => {
        const cut = c.cut
          .map(
            (e) =>
              `    corte sugerido: ${e.from} → ${e.to} (peso ${e.weight})\n${e.locations.map((l) => `      ${l.file}:${l.line}`).join('\n')}`,
          )
          .join('\n');
        return `${i + 1}. em ${c.parent}: ${c.members.length} membros\n    ${c.members.join('\n    ')}\n${cut}`;
      })
      .join('\n\n');
  },
});
