import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { z } from 'zod';

import {
  blockingCount,
  compareModels,
  comparisonMarkdown,
  renameRepo,
  type ModelComparison,
} from '../analysis/compare.js';
import { loadModel, locationSchema, modelField, pathField } from './shared.js';
import { defineCommand } from './types.js';

const findingSchema = z.object({
  key: z.string(),
  kind: z.string(),
  severity: z.string(),
  message: z.string(),
  node: z.string().optional(),
  location: locationSchema.optional(),
  value: z.number().optional(),
});

const metricsSchema = z.object({
  files: z.number(),
  folders: z.number(),
  loc: z.number(),
  edges: z.number(),
  packages: z.number(),
  cycles: z.number(),
  nodesInCycles: z.number(),
  violations: z.number(),
  excessTotal: z.number(),
});

const dependencySchema = z.object({
  from: z.string(),
  to: z.string(),
  weight: z.number(),
  kinds: z.array(z.string()),
  location: locationSchema.optional(),
});

const failOnSchema = z.enum(['none', 'cycles', 'violations', 'regressions']);

export const compareCommand = defineCommand({
  name: 'compare',
  summary: 'Compara a estrutura com outra versão do código (ex.: a base de um PR) e lista o que piorou',
  input: z.object({
    path: pathField,
    model: modelField,
    base: z
      .string()
      .min(1)
      .describe('Pasta com a versão base (outro checkout ou git worktree do mesmo repo)'),
    baseModel: z.string().optional().describe('model.json da base salvo por "scan" (evita varrer de novo)'),
    format: z
      .enum(['text', 'markdown'])
      .default('text')
      .describe('Saída legível: texto ou Markdown (comentário de PR)'),
    out: z.string().optional().describe('Grava o relatório em Markdown neste arquivo'),
    failOn: failOnSchema
      .default('none')
      .describe(
        'Sai com erro se houver: cycles (ciclo novo), violations (ciclo ou violação nova), regressions (inclui excesso) ou none',
      ),
    maxItems: z.number().int().positive().default(20).describe('Máximo de itens por lista no Markdown'),
    linkBase: z
      .string()
      .optional()
      .describe(
        'Prefixo dos links arquivo:linha no Markdown (ex.: https://github.com/dono/repo/blob/<sha>/)',
      ),
  }),
  output: z.object({
    passed: z.boolean(),
    failOn: failOnSchema,
    format: z.enum(['text', 'markdown']),
    before: metricsSchema,
    after: metricsSchema,
    newCycles: z.array(findingSchema),
    newViolations: z.array(findingSchema),
    worseExcess: z.array(findingSchema),
    fixed: z.array(z.object({ key: z.string(), message: z.string(), value: z.number().optional() })),
    newDependencies: z.array(dependencySchema),
    removedDependencies: z.array(dependencySchema),
    newPackages: z.array(z.string()),
    removedPackages: z.array(z.string()),
    markdown: z.string(),
    reportPath: z.string().optional(),
  }),
  run(input, ctx) {
    const head = loadModel(input, ctx);
    const base = loadModel({ path: input.base, model: input.baseModel }, ctx);

    // O nome do repo vem da pasta; um checkout da base em outra pasta ganharia outro nome.
    let baseModel = base.model;
    const headRepos = Object.keys(head.roots);
    const baseRepos = Object.keys(base.roots);
    if (headRepos.length === 1 && baseRepos.length === 1 && headRepos[0] !== baseRepos[0]) {
      baseModel = renameRepo(baseModel, baseRepos[0] as string, headRepos[0] as string);
    }

    const cmp: ModelComparison = compareModels(baseModel, head.model, head.config);
    const markdown = comparisonMarkdown(cmp, {
      failOn: input.failOn,
      maxItems: input.maxItems,
      ...(input.linkBase ? { linkBase: input.linkBase } : {}),
    });
    let reportPath: string | undefined;
    if (input.out) {
      const out = resolve(ctx.cwd, input.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, markdown);
      reportPath = input.out;
    }
    return Promise.resolve({
      passed: blockingCount(cmp, input.failOn) === 0,
      failOn: input.failOn,
      format: input.format,
      ...cmp,
      markdown,
      ...(reportPath ? { reportPath } : {}),
    });
  },
  format: (o) => {
    if (o.format === 'markdown') return o.markdown.trimEnd();
    const lines: string[] = [];
    const worse = o.newCycles.length + o.newViolations.length + o.worseExcess.length;
    lines.push(worse === 0 ? '✓ Nenhuma piora estrutural.' : `✗ ${worse} pioras estruturais:`);
    for (const f of [...o.newCycles, ...o.newViolations, ...o.worseExcess])
      lines.push(`  - ${f.message}${f.location ? `\n      ${f.location.file}:${f.location.line}` : ''}`);
    if (o.newDependencies.length > 0) {
      lines.push(`+ ${o.newDependencies.length} dependências novas entre pastas:`);
      for (const d of o.newDependencies) lines.push(`  - ${d.from} → ${d.to} (${d.weight})`);
    }
    if (o.newPackages.length > 0) lines.push(`+ Pacotes externos novos: ${o.newPackages.join(', ')}`);
    if (o.fixed.length > 0) lines.push(`↑ ${o.fixed.length} achados da base foram resolvidos.`);
    const d = (k: keyof typeof o.before) => `${o.before[k]} → ${o.after[k]}`;
    lines.push(
      `Ciclos ${d('cycles')} · violações ${d('violations')} · excesso ${d('excessTotal')} · arquivos ${d('files')} · dependências ${d('edges')}`,
    );
    if (o.reportPath) lines.push(`Relatório em Markdown gravado em ${o.reportPath}`);
    if (!o.passed) lines.push(`Falhou: há pioras que contam para --fail-on ${o.failOn}.`);
    return lines.join('\n');
  },
  exitCode: (o) => (o.passed ? 0 : 1),
});
