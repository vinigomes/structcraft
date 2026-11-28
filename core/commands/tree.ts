import { z } from 'zod';

import { loadModel, modelField, pathField, requireNode } from './shared.js';
import { defineCommand } from './types.js';

const entry = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  depth: z.number(),
  files: z.number(),
  loc: z.number(),
});

export const treeCommand = defineCommand({
  name: 'tree',
  summary: 'Lista a hierarquia (repo → pastas → arquivos) com contagem de arquivos e linhas',
  input: z.object({
    path: pathField,
    model: modelField,
    node: z.string().optional().describe('Nó inicial (padrão: raiz)'),
    depth: z.number().int().min(0).default(3).describe('Profundidade máxima a partir do nó'),
    external: z.boolean().default(false).describe('Inclui pacotes externos'),
  }),
  output: z.object({ nodes: z.array(entry) }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const h = loaded.hierarchy;
    const start = input.node ? requireNode(loaded, input.node) : h.root;
    const nodes: z.infer<typeof entry>[] = [];
    const visit = (id: string, depth: number) => {
      const node = h.get(id);
      if (!node || (node.external && !input.external)) return;
      const leaves = h.leaves(id).filter((l) => h.get(l)?.kind === 'file');
      const loc = leaves.reduce((sum, l) => sum + (h.get(l)?.loc ?? 0), 0);
      nodes.push({ id, kind: node.kind, name: node.name, depth, files: leaves.length, loc });
      if (depth < input.depth) for (const child of h.childrenOf(id)) visit(child, depth + 1);
    };
    visit(start, 0);
    return Promise.resolve({ nodes });
  },
  format: (o) =>
    o.nodes
      .map((n) => {
        const meta = n.kind === 'file' ? `${n.loc} loc` : `${n.files} arq, ${n.loc} loc`;
        return `${'  '.repeat(n.depth)}${n.name}${n.kind === 'file' ? '' : '/'}  (${meta})`;
      })
      .join('\n'),
});
