import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { z } from 'zod';

import { loadWorkspace } from '../extract/workspace.js';
import { buildPayload, renderAppHtml } from '../report/html.js';
import { readSavedHistory } from './history.js';
import { loadModel, modelField, pathField } from './shared.js';
import { defineCommand } from './types.js';

export const reportCommand = defineCommand({
  name: 'report',
  summary:
    'Gera um relatório HTML autocontido e interativo (matriz, mapa, achados, evolução), que funciona offline',
  input: z.object({
    path: pathField,
    model: modelField,
    out: z.string().default('structcraft-report.html').describe('Arquivo de saída'),
  }),
  output: z.object({ out: z.string(), bytes: z.number(), files: z.number(), edges: z.number() }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    // a aba Evolução aparece quando já existe um `structcraft history` salvo
    const history = readSavedHistory(loadWorkspace(resolve(ctx.cwd, input.path)));
    const html = renderAppHtml({
      ...buildPayload(loaded.model, loaded.config, 'report'),
      ...(history ? { history } : {}),
    });
    const out = resolve(ctx.cwd, input.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, html);
    return Promise.resolve({
      out: input.out,
      bytes: Buffer.byteLength(html),
      files: loaded.model.nodes.filter((n) => n.kind === 'file').length,
      edges: loaded.model.edges.length,
    });
  },
  format: (o) =>
    `Relatório gravado em ${o.out} (${Math.round(o.bytes / 1024)} KB, ${o.files} arquivos, ${o.edges} arestas).`,
});
