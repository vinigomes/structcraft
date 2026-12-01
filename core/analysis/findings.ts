import type { StructcraftConfig } from '../model/config.js';
import type { Finding } from '../model/types.js';
import { allCycles, cycleKey } from './cycles.js';
import { computeExcess } from './excess.js';
import type { Hierarchy } from './hierarchy.js';
import { checkRules, effectiveRules, violationKey } from './rules.js';

export interface KeyedFinding extends Finding {
  /** Chave estável, usada para comparar com o baseline. */
  key: string;
  /** Valor numérico (excesso), quando aplicável: piorar conta como regressão. */
  value?: number;
}

/** Achados estruturais que o gate de CI compara com o baseline: ciclos, violações e excesso acima do limite. */
export function structuralFindings(h: Hierarchy, config: StructcraftConfig | undefined): KeyedFinding[] {
  const filter = { includeTypeOnly: config?.analysis?.typeOnlyInCycles ?? false };
  const out: KeyedFinding[] = [];

  for (const c of allCycles(h, filter)) {
    const first = c.cut[0];
    const loc = first ? h.model.edges[first.edgeIndexes[0] ?? -1]?.locations[0] : undefined;
    out.push({
      key: cycleKey(c),
      kind: 'cycle',
      severity: 'error',
      message: `Ciclo entre ${c.members.length} itens em ${c.parent}: ${c.members.map((m) => h.label(m)).join(', ')}`,
      node: c.parent,
      ...(loc ? { location: loc } : {}),
    });
  }

  for (const v of checkRules(h, effectiveRules(config))) {
    // Avisos não barram o gate; e ciclos de regras "noCycles" já entram acima como achados "cycle".
    if (v.severity !== 'error' || v.cycle) continue;
    const loc = v.locations[0];
    out.push({
      key: violationKey(v),
      kind: 'rule-violation',
      severity: 'error',
      message: `${v.message}: ${v.from} → ${v.to}`,
      node: v.from,
      ...(loc ? { location: loc } : {}),
    });
  }

  const threshold = config?.excess?.threshold ?? 0;
  for (const e of computeExcess(h, config?.excess ?? {}, filter)) {
    if (e.excess <= threshold) continue;
    out.push({
      key: `excess:${e.node}`,
      kind: 'excess',
      severity: 'warning',
      message: `Excesso de complexidade ${e.excess} em ${e.node} (limite ${threshold})`,
      node: e.node,
      value: e.excess,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export interface BaselineEntry {
  key: string;
  message: string;
  value?: number;
}

export interface Baseline {
  schemaVersion: 1;
  entries: BaselineEntry[];
}

export interface Comparison {
  /** Achados novos ou que pioraram (excesso maior que no baseline). */
  regressions: KeyedFinding[];
  /** Entradas do baseline que não existem mais. */
  fixed: BaselineEntry[];
  unchanged: number;
}

export function toBaseline(findings: readonly KeyedFinding[]): Baseline {
  return {
    schemaVersion: 1,
    entries: findings.map((f) => ({
      key: f.key,
      message: f.message,
      ...(f.value !== undefined ? { value: f.value } : {}),
    })),
  };
}

export function compareWithBaseline(current: readonly KeyedFinding[], baseline: Baseline): Comparison {
  const base = new Map(baseline.entries.map((e) => [e.key, e]));
  const currentKeys = new Set(current.map((f) => f.key));
  const regressions: KeyedFinding[] = [];
  let unchanged = 0;
  for (const f of current) {
    const b = base.get(f.key);
    if (!b) regressions.push(f);
    else if (f.value !== undefined && b.value !== undefined && f.value > b.value + 1e-9) {
      regressions.push({ ...f, message: `${f.message} — piorou (era ${b.value})` });
    } else unchanged++;
  }
  const fixed = baseline.entries.filter((e) => !currentKeys.has(e.key));
  return { regressions, fixed, unchanged };
}
