import { z } from 'zod';

import { levelizeChildren } from '../analysis/levels.js';
import { loadModel, modelField, pathField, requireNode, structuralFilter } from './shared.js';
import { defineCommand } from './types.js';

export const levelsCommand = defineCommand({
  name: 'levels',
  summary: 'Levelização dos filhos de um nó (base embaixo, consumidores em cima)',
  input: z.object({
    path: pathField,
    model: modelField,
    node: z.string().optional().describe('Nó (padrão: raiz)'),
  }),
  output: z.object({
    parent: z.string(),
    levels: z.array(z.object({ node: z.string(), level: z.number(), component: z.number() })),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const parent = input.node ? requireNode(loaded, input.node) : loaded.hierarchy.root;
    return Promise.resolve({
      parent,
      levels: levelizeChildren(loaded.hierarchy, parent, structuralFilter(loaded.config)),
    });
  },
  format: (o) => {
    const byLevel = new Map<number, string[]>();
    for (const l of o.levels) byLevel.set(l.level, [...(byLevel.get(l.level) ?? []), l.node]);
    return [...byLevel.entries()].map(([level, nodes]) => `nível ${level}: ${nodes.join(', ')}`).join('\n');
  },
});
