import { z } from 'zod';

import type { Hierarchy } from '../analysis/hierarchy.js';
import { loadModel, modelField, pathField, requireNode } from './shared.js';
import { defineCommand } from './types.js';

const depEntry = z.object({ node: z.string(), weight: z.number(), kinds: z.array(z.string()) });

type Level = 'file' | 'folder' | 'repo';

function mapTo(h: Hierarchy, id: string, level: Level): string {
  const node = h.get(id);
  if (!node || node.external || level === 'file') return id;
  if (level === 'repo') return h.repoOf(id);
  return node.parent ?? id;
}

export const depsCommand = defineCommand({
  name: 'deps',
  summary: 'Dependências e dependentes de um nó (arquivo, pasta ou repo)',
  input: z.object({
    path: pathField,
    model: modelField,
    node: z.string().describe('ID do nó, ex.: meu-repo:src/modules/pedido'),
    direction: z.enum(['out', 'in', 'both']).default('both'),
    level: z.enum(['file', 'folder', 'repo']).default('file').describe('Agrega a outra ponta neste nível'),
  }),
  output: z.object({
    node: z.string(),
    outgoing: z.array(depEntry),
    incoming: z.array(depEntry),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const h = loaded.hierarchy;
    const id = requireNode(loaded, input.node);
    const inside = new Set(h.leaves(id));
    const out = new Map<string, { weight: number; kinds: Set<string> }>();
    const inc = new Map<string, { weight: number; kinds: Set<string> }>();
    const add = (map: typeof out, key: string, weight: number, kind: string) => {
      const e = map.get(key) ?? { weight: 0, kinds: new Set<string>() };
      e.weight += weight;
      e.kinds.add(kind);
      map.set(key, e);
    };
    for (const edge of h.model.edges) {
      const fromIn = inside.has(edge.from);
      const toIn = inside.has(edge.to);
      if (fromIn && !toIn && input.direction !== 'in')
        add(out, mapTo(h, edge.to, input.level), edge.weight, edge.kind);
      if (toIn && !fromIn && input.direction !== 'out')
        add(inc, mapTo(h, edge.from, input.level), edge.weight, edge.kind);
    }
    const list = (map: typeof out) =>
      [...map.entries()]
        .map(([node, e]) => ({ node, weight: e.weight, kinds: [...e.kinds].sort() }))
        .sort((a, b) => b.weight - a.weight || (a.node < b.node ? -1 : 1));
    return Promise.resolve({ node: id, outgoing: list(out), incoming: list(inc) });
  },
  format: (o) => {
    const fmt = (l: { node: string; weight: number; kinds: string[] }[]) =>
      l.length === 0
        ? '  (nenhuma)'
        : l.map((d) => `  ${String(d.weight).padStart(4)}  ${d.node}  [${d.kinds.join(', ')}]`).join('\n');
    return [o.node, 'Depende de:', fmt(o.outgoing), 'Usado por:', fmt(o.incoming)].join('\n');
  },
});
