import { z } from 'zod';

import { aggregateChildren } from '../analysis/aggregate.js';
import { levelize } from '../analysis/levels.js';
import { loadModel, modelField, pathField, requireNode, structuralFilter } from './shared.js';
import { defineCommand } from './types.js';

export const matrixCommand = defineCommand({
  name: 'matrix',
  summary: 'Matriz de dependências (DSM) entre os filhos de um nó, em ordem levelizada',
  input: z.object({
    path: pathField,
    model: modelField,
    node: z.string().optional().describe('Nó cujos filhos formam a matriz (padrão: raiz)'),
    typeOnly: z.boolean().default(true).describe('Inclui arestas type-only nas células'),
  }),
  output: z.object({
    parent: z.string(),
    order: z.array(z.object({ node: z.string(), label: z.string(), level: z.number() })),
    cells: z.array(
      z.object({ row: z.number(), col: z.number(), weight: z.number(), kinds: z.array(z.string()) }),
    ),
    upward: z.number().describe('Células abaixo da diagonal: dependências "para cima" (indicam ciclo)'),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const h = loaded.hierarchy;
    const parent = input.node ? requireNode(loaded, input.node) : h.root;
    const levels = levelize(aggregateChildren(h, parent, structuralFilter(loaded.config)));
    const order = levels.map((l) => ({ node: l.node, label: h.label(l.node), level: l.level }));
    const index = new Map(order.map((o, i) => [o.node, i]));
    const agg = aggregateChildren(h, parent, { includeTypeOnly: input.typeOnly });
    const cells = agg.edges
      .map((e) => ({
        row: index.get(e.from) ?? -1,
        col: index.get(e.to) ?? -1,
        weight: e.weight,
        kinds: e.kinds,
      }))
      .filter((c) => c.row >= 0 && c.col >= 0)
      .sort((a, b) => a.row - b.row || a.col - b.col);
    return Promise.resolve({ parent, order, cells, upward: cells.filter((c) => c.col < c.row).length });
  },
  format: (o) => {
    if (o.order.length === 0) return `${o.parent}: sem filhos`;
    const grid = o.order.map(() => o.order.map(() => ''));
    for (const c of o.cells) {
      const row = grid[c.row];
      if (row) row[c.col] = String(c.weight);
    }
    const w = Math.max(3, ...o.cells.map((c) => String(c.weight).length + 1));
    const labelW = Math.max(...o.order.map((x, i) => `${i + 1}. ${x.label}`.length));
    const header = `${''.padEnd(labelW)} ${o.order.map((_, i) => String(i + 1).padStart(w)).join('')}`;
    const rows = o.order.map((x, i) => {
      const cells = (grid[i] ?? [])
        .map((v, j) => (i === j ? '■'.padStart(w) : (v || '·').padStart(w)))
        .join('');
      return `${`${i + 1}. ${x.label}`.padEnd(labelW)} ${cells}`;
    });
    const legend = 'Linha depende de coluna. Abaixo da diagonal = dependência para cima (ciclo).';
    return [header, ...rows, '', `${legend} Para cima: ${o.upward}`].join('\n');
  },
});
