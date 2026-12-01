import type { StructcraftConfig } from '../model/config.js';
import type { HistoryMetrics, HistoryPoint } from '../model/history.js';
import type { Model } from '../model/types.js';
import { allCycles } from './cycles.js';
import { computeExcess } from './excess.js';
import { Hierarchy } from './hierarchy.js';
import { checkRules, effectiveRules } from './rules.js';

/**
 * Evolução da estrutura ao longo dos commits.
 * Este arquivo roda também no navegador (aba Evolução da UI): nada de Node aqui.
 */

/** Sobe quando o cálculo das métricas muda, para invalidar o cache de `.structcraft/history.json`. */
export const HISTORY_METRICS_VERSION = 1;

export type { HistoryMetrics, HistoryPoint, HistorySeries } from '../model/history.js';

export type MetricKey = keyof HistoryMetrics;

export interface MetricInfo {
  key: MetricKey;
  label: string;
  /** Qual direção é melhora. "neutral" = tamanho do código, que não é bom nem ruim por si. */
  better: 'lower' | 'neutral';
}

export const HISTORY_METRICS: readonly MetricInfo[] = [
  { key: 'cycles', label: 'Ciclos', better: 'lower' },
  { key: 'nodesInCycles', label: 'Itens em ciclos', better: 'lower' },
  { key: 'largestCycle', label: 'Maior ciclo', better: 'lower' },
  { key: 'violations', label: 'Violações', better: 'lower' },
  { key: 'excessTotal', label: 'Excesso total', better: 'lower' },
  { key: 'excessMax', label: 'Maior excesso', better: 'lower' },
  { key: 'files', label: 'Arquivos', better: 'neutral' },
  { key: 'dependencies', label: 'Dependências', better: 'neutral' },
];

const round = (n: number): number => Math.round(n * 100) / 100;

/** Métricas de um modelo, com as mesmas regras e filtros de `cycles`, `rules-check` e `excess`. */
export function measure(model: Model, config: StructcraftConfig | undefined): HistoryMetrics {
  const h = new Hierarchy(model);
  const filter = { includeTypeOnly: config?.analysis?.typeOnlyInCycles ?? false };
  const external = new Set(model.nodes.filter((n) => n.external).map((n) => n.id));
  const cycles = allCycles(h, filter);
  const excess = computeExcess(h, config?.excess ?? {}, filter);
  return {
    files: model.nodes.filter((n) => n.kind === 'file' && !n.external).length,
    dependencies: model.edges.filter((e) => !external.has(e.from) && !external.has(e.to)).length,
    cycles: cycles.length,
    nodesInCycles: cycles.reduce((s, c) => s + c.members.length, 0),
    largestCycle: cycles.reduce((m, c) => Math.max(m, c.members.length), 0),
    violations: checkRules(h, effectiveRules(config)).length,
    excessTotal: round(excess.reduce((s, e) => s + e.excess, 0)),
    excessMax: round(excess.reduce((m, e) => Math.max(m, e.excess), 0)),
  };
}

export type TrendDirection = 'better' | 'worse' | 'same' | 'changed';

export interface MetricTrend {
  key: MetricKey;
  label: string;
  first: number;
  last: number;
  delta: number;
  /** "changed" = mudou numa métrica neutra (tamanho). */
  direction: TrendDirection;
}

/** Comparação entre o primeiro e o último ponto da série. */
export function historyTrend(points: readonly HistoryPoint[]): MetricTrend[] {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return [];
  return HISTORY_METRICS.map((m) => {
    const a = first.metrics[m.key];
    const b = last.metrics[m.key];
    return {
      key: m.key,
      label: m.label,
      first: a,
      last: b,
      delta: round(b - a),
      direction: direction(m, a, b),
    };
  });
}

/** Direção da mudança entre dois valores de uma métrica. */
export function direction(metric: MetricInfo, before: number, after: number): TrendDirection {
  if (Math.abs(after - before) < 1e-9) return 'same';
  if (metric.better === 'neutral') return 'changed';
  return after < before ? 'better' : 'worse';
}

/**
 * Índices de até `max` itens espaçados por igual entre 0 e `length − 1`, sempre com o primeiro e o último.
 * Determinístico: a mesma entrada escolhe os mesmos commits.
 */
export function sampleIndexes(length: number, max: number): number[] {
  if (length <= 0 || max <= 0) return [];
  if (max === 1) return [length - 1];
  if (length <= max) return Array.from({ length }, (_, i) => i);
  const out = new Set<number>();
  for (let i = 0; i < max; i++) out.add(Math.round((i * (length - 1)) / (max - 1)));
  return [...out].sort((a, b) => a - b);
}
