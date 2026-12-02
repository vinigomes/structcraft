import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { z } from 'zod';

import {
  compareWithBaseline,
  structuralFindings,
  toBaseline,
  type Baseline,
  type KeyedFinding,
} from '../analysis/findings.js';
import { loadWorkspace } from '../extract/workspace.js';
import { stableStringify } from '../serialize.js';
import { loadModel, modelField, pathField } from './shared.js';
import { defineCommand, type CommandContext } from './types.js';

const baselineField = z
  .string()
  .optional()
  .describe('Arquivo de baseline (padrão: <workspace>/.structcraft/baseline.json)');

function baselinePath(input: { path: string; baseline?: string | undefined }, cwd: string): string {
  if (input.baseline) return resolve(cwd, input.baseline);
  return join(loadWorkspace(resolve(cwd, input.path)).rootDir, '.structcraft', 'baseline.json');
}

/** Baseline do disco ou, numa análise guardada, o que veio do repo junto com ela. */
function readBaseline(
  input: { path: string; baseline?: string | undefined },
  ctx: CommandContext,
): { baseline: Baseline; baselineFound: boolean } {
  const empty: Baseline = { schemaVersion: 1, entries: [] };
  if (ctx.source) {
    const saved = ctx.source.baseline;
    return { baseline: saved ?? empty, baselineFound: saved !== undefined };
  }
  const file = baselinePath(input, ctx.cwd);
  if (!existsSync(file)) return { baseline: empty, baselineFound: false };
  return { baseline: JSON.parse(readFileSync(file, 'utf8')) as Baseline, baselineFound: true };
}

export const baselineSaveCommand = defineCommand({
  name: 'baseline-save',
  summary: 'Grava o estado atual (ciclos, violações, excesso) como baseline para o gate de CI',
  input: z.object({ path: pathField, model: modelField, baseline: baselineField }),
  output: z.object({ entries: z.number(), file: z.string() }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const baseline = toBaseline(structuralFindings(loaded.hierarchy, loaded.config));
    const file = baselinePath(input, ctx.cwd);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, stableStringify(baseline));
    return Promise.resolve({
      entries: baseline.entries.length,
      file: input.baseline ?? '.structcraft/baseline.json',
    });
  },
  format: (o) =>
    `Baseline com ${o.entries} achados gravado em ${o.file}. Faça commit dele junto com o código.`,
});

const findingSchema = z.object({
  key: z.string(),
  kind: z.string(),
  severity: z.string(),
  message: z.string(),
  node: z.string().optional(),
  location: z.object({ file: z.string(), line: z.number() }).optional(),
  value: z.number().optional(),
});

export const checkCommand = defineCommand({
  name: 'check',
  summary: 'Gate de CI: falha só se houver regressão em relação ao baseline',
  input: z.object({
    path: pathField,
    model: modelField,
    baseline: baselineField,
    format: z.enum(['text', 'junit', 'gitlab', 'github']).default('text').describe('Formato do relatório'),
    out: z.string().optional().describe('Grava o relatório (junit/gitlab) neste arquivo'),
  }),
  output: z.object({
    passed: z.boolean(),
    baselineFound: z.boolean(),
    regressions: z.array(findingSchema),
    fixed: z.array(z.object({ key: z.string(), message: z.string(), value: z.number().optional() })),
    unchanged: z.number(),
    report: z.string().optional(),
  }),
  run(input, ctx) {
    const loaded = loadModel(input, ctx);
    const { baseline, baselineFound } = readBaseline(input, ctx);
    const current = structuralFindings(loaded.hierarchy, loaded.config);
    const cmp = compareWithBaseline(current, baseline);

    let report: string | undefined;
    if (input.format === 'junit') report = junit(cmp.regressions);
    if (input.format === 'gitlab')
      report = gitlab(cmp.regressions, loaded.hierarchy.pathOf.bind(loaded.hierarchy));
    if (input.format === 'github')
      report = github(cmp.regressions, loaded.hierarchy.pathOf.bind(loaded.hierarchy));
    if (report !== undefined && input.out) {
      const out = resolve(ctx.cwd, input.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, report);
    }

    return Promise.resolve({
      passed: cmp.regressions.length === 0,
      baselineFound,
      regressions: cmp.regressions,
      fixed: cmp.fixed,
      unchanged: cmp.unchanged,
      ...(report !== undefined && !input.out ? { report } : {}),
    });
  },
  format: (o) => {
    if (o.report !== undefined) return o.report.trimEnd();
    const lines: string[] = [];
    if (!o.baselineFound)
      lines.push(
        'Aviso: baseline não encontrado — todo achado conta como regressão. Rode "structcraft baseline-save".',
      );
    if (o.passed) lines.push(`✓ Sem regressões estruturais (${o.unchanged} achados já conhecidos).`);
    else {
      lines.push(`✗ ${o.regressions.length} regressões estruturais:`);
      for (const r of o.regressions)
        lines.push(`  - ${r.message}${r.location ? `\n      ${r.location.file}:${r.location.line}` : ''}`);
    }
    if (o.fixed.length > 0)
      lines.push(
        `↑ ${o.fixed.length} achados do baseline foram resolvidos — atualize com "structcraft baseline-save".`,
      );
    return lines.join('\n');
  },
  exitCode: (o) => (o.passed ? 0 : 1),
});

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function junit(regressions: readonly KeyedFinding[]): string {
  const cases =
    regressions.length === 0
      ? ['    <testcase classname="structcraft" name="sem regressões estruturais"/>']
      : regressions.map(
          (r) =>
            `    <testcase classname="structcraft.${r.kind}" name="${xml(r.key)}">\n      <failure message="${xml(r.message)}">${xml(
              r.location ? `${r.location.file}:${r.location.line}` : (r.node ?? ''),
            )}</failure>\n    </testcase>`,
        );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="structcraft" tests="${Math.max(1, regressions.length)}" failures="${regressions.length}">`,
    `  <testsuite name="structcraft" tests="${Math.max(1, regressions.length)}" failures="${regressions.length}">`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}

/** GitLab Code Quality (CodeClimate) — aparece no widget do MR. */
function gitlab(regressions: readonly KeyedFinding[], pathOf: (id: string) => string): string {
  const issues = regressions.map((r) => ({
    description: r.message,
    check_name: `structcraft/${r.kind}`,
    fingerprint: createHash('sha256').update(r.key).digest('hex'),
    severity: r.severity === 'error' ? 'major' : 'minor',
    location: { path: pathOf(r.location?.file ?? r.node ?? ''), lines: { begin: r.location?.line ?? 1 } },
  }));
  return `${JSON.stringify(issues, null, 2)}\n`;
}

/** Anotações do GitHub Actions. */
function github(regressions: readonly KeyedFinding[], pathOf: (id: string) => string): string {
  return regressions
    .map((r) => {
      const level = r.severity === 'error' ? 'error' : 'warning';
      const props = [
        ...(r.location ? [`file=${pathOf(r.location.file)}`, `line=${r.location.line}`] : []),
        `title=StructCraft (${r.kind})`,
      ];
      return `::${level} ${props.join(',')}::${r.message.replace(/\n/g, ' ')}`;
    })
    .join('\n')
    .concat(regressions.length > 0 ? '\n' : '');
}
