import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { z } from 'zod';

import { actionSchema, applyActions, planMarkdown, summarize } from '../analysis/simulate.js';
import { loadModel, modelField, pathField } from './shared.js';
import { defineCommand } from './types.js';

const summarySchema = z.object({
  cycles: z.number(),
  nodesInCycles: z.number(),
  violations: z.number(),
  excessTotal: z.number(),
});

export const simulateCommand = defineCommand({
  name: 'simulate',
  summary: 'Aplica ações virtuais (mover, renomear, mesclar, extrair, cortar) e mostra o antes/depois',
  input: z.object({
    path: pathField,
    model: modelField,
    actions: z.array(actionSchema).optional().describe('Lista de ações em JSON'),
    actionsFile: z.string().optional().describe('Arquivo JSON com a lista de ações'),
  }),
  output: z.object({
    results: z.array(z.object({ action: actionSchema, ok: z.boolean(), error: z.string().optional() })),
    before: summarySchema,
    after: summarySchema,
    plan: z.string().describe('Plano em Markdown'),
  }),
  run(input, ctx) {
    let actions = input.actions ?? [];
    if (input.actionsFile) {
      const file = resolve(ctx.cwd, input.actionsFile);
      if (!existsSync(file)) throw new Error(`Arquivo de ações não encontrado: ${input.actionsFile}`);
      actions = z.array(actionSchema).parse(JSON.parse(readFileSync(file, 'utf8')));
    }
    if (actions.length === 0)
      throw new Error('Informe ações com --actions <json> ou --actions-file <arquivo>');
    const loaded = loadModel(input, ctx);
    const { model, results } = applyActions(loaded.model, actions);
    const before = summarize(loaded.model, loaded.config);
    const after = summarize(model, loaded.config);
    return Promise.resolve({ results, before, after, plan: planMarkdown(results, before, after) });
  },
  format: (o) => o.plan,
});
