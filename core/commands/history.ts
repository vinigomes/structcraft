import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { z } from 'zod';

import {
  HISTORY_METRICS,
  HISTORY_METRICS_VERSION,
  historyTrend,
  measure,
  sampleIndexes,
  type HistoryMetrics,
  type HistoryPoint,
  type HistorySeries,
} from '../analysis/history.js';
import { CommitCheckout, gitRoot, isShallow, listCommits, treeId } from '../extract/git-history.js';
import { scanWorkspace } from '../extract/scan.js';
import { loadWorkspace, type Workspace } from '../extract/workspace.js';
import { buildPayload, renderAppHtml } from '../report/html.js';
import { stableStringify } from '../serialize.js';
import { loadModel, pathField } from './shared.js';
import { defineCommand } from './types.js';

const metricsSchema = z.object({
  files: z.number(),
  dependencies: z.number(),
  cycles: z.number(),
  nodesInCycles: z.number(),
  largestCycle: z.number(),
  violations: z.number(),
  excessTotal: z.number(),
  excessMax: z.number(),
});

const pointSchema = z.object({
  sha: z.string(),
  date: z.string(),
  subject: z.string(),
  metrics: metricsSchema,
});

const trendSchema = z.object({
  key: z.string(),
  label: z.string(),
  first: z.number(),
  last: z.number(),
  delta: z.number(),
  direction: z.enum(['better', 'worse', 'same', 'changed']),
});

/** Cache em <workspace>/.structcraft/history.json: métricas por commit, reaproveitadas entre execuções. */
interface HistoryCache {
  /** Hoje 1; outro valor = formato desconhecido, cache ignorado. */
  schemaVersion: number;
  /** Muda quando a configuração usada ou o cálculo das métricas mudam; aí o cache é descartado. */
  fingerprint: string;
  points: (HistoryPoint & { tree: string })[];
  /** Última série pedida (lida por `report` e `ui` para a aba Evolução). */
  last: { range: string; shas: string[] };
}

export function historyCachePath(workspaceRoot: string): string {
  return join(workspaceRoot, '.structcraft', 'history.json');
}

/** Última série gravada por `structcraft history`, se existir e for legível. */
export function readSavedHistory(workspace: Workspace): HistorySeries | undefined {
  const file = historyCachePath(workspace.rootDir);
  if (!existsSync(file)) return undefined;
  try {
    const cache = JSON.parse(readFileSync(file, 'utf8')) as HistoryCache;
    if (cache.schemaVersion !== 1 || !Array.isArray(cache.points)) return undefined;
    const bySha = new Map(cache.points.map((p) => [p.sha, p]));
    const points = cache.last.shas
      .map((sha) => bySha.get(sha))
      .filter((p): p is HistoryPoint & { tree: string } => p !== undefined)
      .map(({ sha, date, subject, metrics }) => ({ sha, date, subject, metrics }));
    if (points.length === 0) return undefined;
    return { schemaVersion: 1, workspace: workspace.name, range: cache.last.range, points };
  } catch {
    return undefined;
  }
}

const historyOutputSchema = z.object({
  workspace: z.string(),
  range: z.string(),
  totalCommits: z.number(),
  points: z.array(pointSchema),
  computed: z.number(),
  reused: z.number(),
  skipped: z.array(z.object({ sha: z.string(), reason: z.string() })),
  trend: z.array(trendSchema),
  shallow: z.boolean(),
  cacheFile: z.string().optional(),
  out: z.string().optional(),
});

type HistoryOutput = z.infer<typeof historyOutputSchema>;

const toGitPath = (p: string): string => p.split(sep).join('/');

export const historyCommand = defineCommand({
  name: 'history',
  summary:
    'Evolução da estrutura ao longo dos commits do git: ciclos, violações, excesso e tamanho, commit a commit',
  input: z.object({
    path: pathField,
    range: z
      .string()
      .default('HEAD')
      .describe('Commits a analisar: ref ou intervalo do git (ex.: HEAD, main, v1.0..HEAD)'),
    max: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(20)
      .describe(
        'Máximo de commits analisados, espaçados por igual na faixa (sempre inclui o primeiro e o último)',
      ),
    since: z.string().optional().describe('Só commits a partir desta data (ex.: 2026-01-01, "3 months ago")'),
    config: z
      .enum(['current', 'commit'])
      .default('current')
      .describe(
        'Regras usadas em cada commit: current = o structcraft.yml de hoje em todos (compara igual com igual); commit = o de cada commit',
      ),
    cache: z.boolean().default(true).describe('Reaproveita e grava métricas em .structcraft/history.json'),
    out: z.string().optional().describe('Grava também a interface HTML aberta na aba Evolução'),
  }),
  output: historyOutputSchema,
  run(input, ctx) {
    const workspace = loadWorkspace(resolve(ctx.cwd, input.path));
    const root = gitRoot(workspace.rootDir);
    // caminhos reais: no macOS o tmp é /var → /private/var, e o git devolve o caminho real
    const relRoot = toGitPath(relative(root, realpathSync.native(workspace.rootDir)));
    for (const repo of workspace.repos) {
      const rel = relative(root, realpathSync.native(repo.dir));
      if (rel.startsWith('..'))
        throw new Error(
          `O repo "${repo.name}" fica fora do repositório git de ${relRoot || '.'}: o histórico só funciona com o workspace inteiro num único repositório git.`,
        );
    }
    const configRel = workspace.configPath
      ? toGitPath(relative(root, realpathSync.native(workspace.configPath)))
      : undefined;
    const configText =
      input.config === 'current' && workspace.configPath ? readFileSync(workspace.configPath, 'utf8') : '';

    const commits = listCommits(root, input.range, input.since);
    if (commits.length === 0) throw new Error(`Nenhum commit na faixa "${input.range}".`);
    const sampled = sampleIndexes(commits.length, input.max).map(
      (i) => commits[i] as (typeof commits)[number],
    );

    const fingerprint = createHash('sha256')
      .update(
        stableStringify({
          v: HISTORY_METRICS_VERSION,
          mode: input.config,
          config: configText,
          root: relRoot,
        }),
      )
      .digest('hex');
    const cacheFile = historyCachePath(workspace.rootDir);
    const known = new Map<string, HistoryPoint & { tree: string }>();
    if (input.cache && existsSync(cacheFile)) {
      try {
        const cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as HistoryCache;
        if (cache.schemaVersion === 1 && cache.fingerprint === fingerprint)
          for (const p of cache.points) known.set(p.sha, p);
      } catch {
        // cache ilegível: recalcula tudo
      }
    }
    const byTree = new Map<string, HistoryMetrics>();
    for (const p of known.values()) byTree.set(p.tree, p.metrics);

    const points: HistoryPoint[] = [];
    const skipped: { sha: string; reason: string }[] = [];
    let computed = 0;
    let reused = 0;
    let checkout: CommitCheckout | undefined;
    try {
      for (const c of sampled) {
        const cached = known.get(c.sha);
        if (cached) {
          points.push({ sha: c.sha, date: c.date, subject: c.subject, metrics: cached.metrics });
          reused++;
          continue;
        }
        const tree = treeId(root, c.sha, relRoot);
        if (!tree) {
          skipped.push({ sha: c.sha, reason: `pasta ${relRoot || '.'} não existe neste commit` });
          continue;
        }
        // mesma árvore = mesmo código analisado: as métricas não mudam
        let metrics = byTree.get(tree);
        if (metrics) reused++;
        else {
          checkout ??= new CommitCheckout(root);
          try {
            metrics = measureCommit(checkout, c.sha, relRoot, configRel, configText);
            computed++;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            // a pasta temporária não vai para a saída (determinismo e privacidade)
            skipped.push({ sha: c.sha, reason: message.split(checkout.dir).join('<commit>') });
            continue;
          }
          byTree.set(tree, metrics);
        }
        const point = { sha: c.sha, date: c.date, subject: c.subject, metrics };
        known.set(c.sha, { ...point, tree });
        points.push(point);
      }
    } finally {
      checkout?.dispose();
    }

    const range = input.since ? `${input.range} (desde ${input.since})` : input.range;
    if (input.cache) {
      const cache: HistoryCache = {
        schemaVersion: 1,
        fingerprint,
        points: [...known.values()].sort((a, b) => (a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0)),
        last: { range, shas: points.map((p) => p.sha) },
      };
      mkdirSync(dirname(cacheFile), { recursive: true });
      writeFileSync(cacheFile, stableStringify(cache));
    }

    let out: string | undefined;
    if (input.out) {
      const loaded = loadModel({ path: input.path }, ctx);
      const series: HistorySeries = { schemaVersion: 1, workspace: workspace.name, range, points };
      const html = renderAppHtml({
        ...buildPayload(loaded.model, loaded.config, 'report'),
        history: series,
        view: 'history',
      });
      const file = resolve(ctx.cwd, input.out);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, html);
      out = input.out;
    }

    return Promise.resolve({
      workspace: workspace.name,
      range,
      totalCommits: commits.length,
      points,
      computed,
      reused,
      skipped,
      trend: historyTrend(points),
      shallow: isShallow(root),
      ...(input.cache ? { cacheFile: '.structcraft/history.json' } : {}),
      ...(out ? { out } : {}),
    });
  },
  format: formatHistory,
});

/** Materializa o commit numa pasta temporária, analisa e mede. */
function measureCommit(
  checkout: CommitCheckout,
  sha: string,
  relRoot: string,
  configRel: string | undefined,
  configText: string,
): HistoryMetrics {
  checkout.checkout(sha);
  const target = join(checkout.dir, relRoot);
  if (configRel && configText) {
    const file = join(checkout.dir, configRel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, configText);
  }
  const { model, workspace } = scanWorkspace(target);
  return measure(model, workspace.config);
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function formatHistory(o: HistoryOutput): string {
  const lines: string[] = [];
  const first = o.points[0];
  const last = o.points[o.points.length - 1];
  if (!first || !last) {
    lines.push(`Nenhum commit analisado na faixa ${o.range}.`);
  } else {
    lines.push(
      `Evolução de ${o.workspace}: ${o.points.length} de ${o.totalCommits} commits (${first.sha.slice(0, 7)} → ${last.sha.slice(0, 7)})`,
      '',
    );
    const cols: [string, (p: HistoryPoint) => string][] = [
      ['commit', (p) => p.sha.slice(0, 7)],
      ['data', (p) => p.date.slice(0, 10)],
      ['arquivos', (p) => String(p.metrics.files)],
      ['ciclos', (p) => String(p.metrics.cycles)],
      ['em ciclos', (p) => String(p.metrics.nodesInCycles)],
      ['violações', (p) => String(p.metrics.violations)],
      ['excesso', (p) => String(p.metrics.excessTotal)],
    ];
    const rows = [cols.map(([h]) => h), ...o.points.map((p) => cols.map(([, f]) => f(p)))];
    const widths = cols.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
    for (const r of rows)
      lines.push(
        r.map((cell, i) => (i < 2 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0))).join('  '),
      );
    lines.push('', 'Do primeiro ao último:');
    const symbol = { better: '↓ melhorou', worse: '↑ piorou', same: '= igual', changed: '' } as const;
    for (const t of o.trend) {
      if (!HISTORY_METRICS.some((m) => m.key === t.key)) continue;
      const sign = t.delta > 0 ? '+' : '';
      const note =
        t.direction === 'same'
          ? symbol.same
          : `${sign}${t.delta}${symbol[t.direction] ? ` ${symbol[t.direction]}` : ''}`;
      lines.push(`  ${t.label}: ${t.first} → ${t.last} (${note})`);
    }
  }
  if (o.skipped.length > 0) {
    lines.push('', `${plural(o.skipped.length, 'commit pulado', 'commits pulados')}:`);
    for (const s of o.skipped) lines.push(`  ${s.sha.slice(0, 7)}: ${s.reason}`);
  }
  if (o.shallow)
    lines.push(
      '',
      'Aviso: clone raso (shallow) — só parte do histórico está disponível. Use fetch-depth: 0 no CI.',
    );
  lines.push(
    '',
    `${plural(o.computed, 'commit analisado', 'commits analisados')} agora, ${plural(o.reused, 'reaproveitado', 'reaproveitados')} do cache.`,
  );
  if (o.out) lines.push(`Gráficos em ${o.out} (aba Evolução).`);
  return lines.join('\n');
}
