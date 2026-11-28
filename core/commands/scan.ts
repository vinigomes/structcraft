import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { z } from 'zod';

import { scanWorkspace } from '../extract/scan.js';
import { stableStringify } from '../serialize.js';
import { pathField } from './shared.js';
import { defineCommand } from './types.js';

export const scanCommand = defineCommand({
  name: 'scan',
  summary: 'Analisa o workspace/repo e grava o modelo em .structcraft/model.json',
  input: z.object({
    path: pathField,
    out: z.string().optional().describe('Onde gravar o modelo (padrão: <workspace>/.structcraft/model.json)'),
    save: z.boolean().default(true).describe('Grava o modelo em disco'),
  }),
  output: z.object({
    workspace: z.string(),
    repos: z.array(z.string()),
    files: z.number(),
    folders: z.number(),
    packages: z.number(),
    edges: z.number(),
    findings: z.record(z.string(), z.number()),
    modelPath: z.string().optional(),
  }),
  run(input, ctx) {
    const { model, workspace } = scanWorkspace(resolve(ctx.cwd, input.path));
    const count = (kind: string) => model.nodes.filter((n) => n.kind === kind).length;
    const findings: Record<string, number> = {};
    for (const f of model.findings) findings[f.kind] = (findings[f.kind] ?? 0) + 1;

    let modelPath: string | undefined;
    if (input.save) {
      const out = input.out
        ? resolve(ctx.cwd, input.out)
        : join(workspace.rootDir, '.structcraft', 'model.json');
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, stableStringify(model));
      const rel = relative(ctx.cwd, out).split('\\').join('/');
      modelPath = rel && !rel.startsWith('..') ? rel : out;
    }
    return Promise.resolve({
      workspace: model.workspace,
      repos: workspace.repos.map((r) => r.name),
      files: count('file'),
      folders: count('folder') + count('submodule'),
      packages: count('package'),
      edges: model.edges.length,
      findings,
      ...(modelPath ? { modelPath } : {}),
    });
  },
  format: (o) => {
    const findings = Object.entries(o.findings)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    return [
      `Workspace ${o.workspace} (${o.repos.join(', ')})`,
      `${o.files} arquivos, ${o.folders} pastas, ${o.packages} pacotes externos, ${o.edges} arestas`,
      `Achados: ${findings || 'nenhum'}`,
      ...(o.modelPath ? [`Modelo gravado em ${o.modelPath}`] : []),
    ].join('\n');
  },
});
