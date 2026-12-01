import {
  DEFAULT_LAYERS,
  type ForbidRule,
  type LayerConfig,
  type NoCyclesRule,
  type RuleConfig,
  type Severity,
  type StructcraftConfig,
} from '../model/config.js';
import type { EdgeKind, SourceLocation } from '../model/types.js';
import { allCycles } from './cycles.js';
import { globToRegExp, matchAny } from './glob.js';
import type { Hierarchy } from './hierarchy.js';

export const DEFAULT_RULES: RuleConfig[] = [
  {
    forbid: { from: 'src/shared/**', to: 'src/modules/**' },
    reason: 'código compartilhado não pode depender de módulos',
  },
];

export interface Violation {
  /**
   * "layer:<de>><para>", "layer-skip:<de>><para>", "forbid:<id ou índice>" ou "no-cycles:<id ou índice>".
   * Estável: entra na chave do baseline.
   */
  rule: string;
  /** "error" barra o rules-check e o gate de CI; "warning" só avisa. */
  severity: Severity;
  message: string;
  from: string;
  to: string;
  /** Tipos de aresta envolvidos (import, di-inject…). */
  kinds: EdgeKind[];
  layerFrom?: string;
  layerTo?: string;
  /** Só em violações "no-cycles": membros do ciclo (o par from → to é o corte sugerido). */
  cycle?: string[];
  locations: SourceLocation[];
}

export interface RuleSet {
  layers: LayerConfig[];
  rules: RuleConfig[];
  strict: boolean;
  /** Arestas type-only contam para as regras "noCycles"? Segue analysis.typeOnlyInCycles. */
  typeOnlyInCycles?: boolean;
}

/** Regras efetivas: as do structcraft.yml ou, na ausência, as padrão. */
export function effectiveRules(config: StructcraftConfig | undefined): RuleSet {
  return {
    layers: config?.layers ?? DEFAULT_LAYERS,
    rules: config?.rules ?? DEFAULT_RULES,
    strict: config?.strict ?? false,
    typeOnlyInCycles: config?.analysis?.typeOnlyInCycles ?? false,
  };
}

export function isForbidRule(rule: RuleConfig): rule is ForbidRule {
  return 'forbid' in rule;
}

export function isNoCyclesRule(rule: RuleConfig): rule is NoCyclesRule {
  return 'noCycles' in rule;
}

/** Identificador da regra na violação: usa o `id` declarado ou, na falta, o índice na lista. */
export function ruleId(rule: RuleConfig, index: number): string {
  const kind = isForbidRule(rule) ? 'forbid' : 'no-cycles';
  return `${kind}:${rule.id ?? String(index)}`;
}

export type LayerVerdict =
  { allowed: true } | { allowed: false; kind: 'upward' | 'skip' | 'not-allowed'; message: string };

/**
 * Uma dependência da camada `a` para a camada `b` (índices em `layers`) é permitida?
 * Com `mayDependOn` na camada de origem, vale a lista; sem ela, vale a ordem (cima depende de baixo)
 * e, em modo estrito, a proibição de pular camadas.
 */
export function layerVerdict(
  a: number,
  b: number,
  ruleSet: Pick<RuleSet, 'layers' | 'strict'>,
): LayerVerdict {
  if (a === b || a < 0 || b < 0) return { allowed: true };
  const from = ruleSet.layers[a];
  const to = ruleSet.layers[b];
  const la = from?.name ?? '';
  const lb = to?.name ?? '';
  if (from?.mayDependOn) {
    if (from.mayDependOn.includes(lb)) return { allowed: true };
    const allowed = from.mayDependOn.length > 0 ? from.mayDependOn.join(', ') : 'nenhuma outra camada';
    return {
      allowed: false,
      kind: 'not-allowed',
      message: `Camada "${la}" não pode depender de "${lb}" (permitidas: ${allowed})`,
    };
  }
  if (b < a)
    return {
      allowed: false,
      kind: 'upward',
      message: `Camada "${la}" não pode depender da camada superior "${lb}"`,
    };
  if (ruleSet.strict && b > a + 1)
    return {
      allowed: false,
      kind: 'skip',
      message: `Camada "${la}" pula camadas ao depender de "${lb}" (modo estrito)`,
    };
  return { allowed: true };
}

/** Índice da primeira camada que casa com o caminho, ou -1. */
export function layerIndex(path: string, layers: readonly LayerConfig[]): number {
  return layers.findIndex((l) => matchAny(path, l.match));
}

/** Segmento que identifica o "módulo" de um caminho segundo o padrão (o que casa com o primeiro `*`). */
function moduleSegment(pattern: string, path: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1) return undefined;
  const prefix = pattern.slice(0, star);
  if (!path.startsWith(prefix)) return undefined;
  return path.slice(prefix.length).split('/')[0];
}

export function checkRules(h: Hierarchy, ruleSet: RuleSet): Violation[] {
  const { layers, rules } = ruleSet;
  const layerCache = new Map<string, number>();
  const layerOf = (id: string) => {
    let idx = layerCache.get(id);
    if (idx === undefined) {
      idx = layerIndex(h.pathOf(id), layers);
      layerCache.set(id, idx);
    }
    return idx;
  };
  const compiled = rules.flatMap((r, i) =>
    isForbidRule(r)
      ? [
          {
            rule: r,
            id: ruleId(r, i),
            severity: r.severity ?? 'error',
            from: globToRegExp(r.forbid.from),
            to: globToRegExp(r.forbid.to),
          },
        ]
      : [],
  );

  const byKey = new Map<string, Violation>();
  const push = (v: Omit<Violation, 'kinds' | 'locations'>, kind: EdgeKind, locations: SourceLocation[]) => {
    const key = `${v.rule}\u0000${v.from}\u0000${v.to}`;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.kinds.includes(kind)) existing.kinds.push(kind);
      existing.locations.push(...locations);
    } else {
      byKey.set(key, { ...v, kinds: [kind], locations: [...locations] });
    }
  };
  for (const edge of h.model.edges) {
    const fromNode = h.get(edge.from);
    const toNode = h.get(edge.to);
    if (!fromNode || !toNode || fromNode.external || toNode.external) continue;
    const fromPath = h.pathOf(edge.from);
    const toPath = h.pathOf(edge.to);
    const sameRepo = h.repoOf(edge.from) === h.repoOf(edge.to);

    if (sameRepo && layers.length > 0) {
      const a = layerOf(edge.from);
      const b = layerOf(edge.to);
      const verdict = layerVerdict(a, b, ruleSet);
      if (!verdict.allowed) {
        const la = layers[a]?.name ?? '';
        const lb = layers[b]?.name ?? '';
        push(
          {
            rule: `${verdict.kind === 'skip' ? 'layer-skip' : 'layer'}:${la}>${lb}`,
            severity: 'error',
            message: verdict.message,
            from: edge.from,
            to: edge.to,
            layerFrom: la,
            layerTo: lb,
          },
          edge.kind,
          edge.locations,
        );
      }
    }

    for (const { rule, id, severity, from, to } of compiled) {
      if (!from.test(fromPath) || !to.test(toPath)) continue;
      if (rule.forbid.unlessSameModule && sameRepo) {
        const ma = moduleSegment(rule.forbid.from, fromPath);
        const mb = moduleSegment(rule.forbid.to, toPath);
        if (ma !== undefined && ma === mb) continue;
      }
      push(
        {
          rule: id,
          severity,
          message: rule.reason ?? `Dependência proibida: ${rule.forbid.from} → ${rule.forbid.to}`,
          from: edge.from,
          to: edge.to,
        },
        edge.kind,
        edge.locations,
      );
    }
  }

  const cycleRules = rules.flatMap((r, i) =>
    isNoCyclesRule(r)
      ? [
          {
            rule: r,
            id: ruleId(r, i),
            severity: r.severity ?? 'error',
            scope: typeof r.noCycles === 'string' ? [r.noCycles] : r.noCycles,
          },
        ]
      : [],
  );
  if (cycleRules.length > 0) {
    const cycles = allCycles(h, { includeTypeOnly: ruleSet.typeOnlyInCycles ?? false });
    for (const cycle of cycles) {
      const paths = cycle.members.map((m) => h.pathOf(m));
      for (const { rule, id, severity, scope } of cycleRules) {
        if (!paths.every((p) => matchAny(p, scope))) continue;
        const where = h.pathOf(cycle.parent) || h.label(cycle.parent);
        const names = cycle.members.map((m) => h.label(m)).join(', ');
        for (const cut of cycle.cut) {
          for (const index of cut.edgeIndexes) {
            const edge = h.model.edges[index];
            if (!edge) continue;
            push(
              {
                rule: id,
                severity,
                message: rule.reason
                  ? `${rule.reason} (ciclo em ${where}: ${names}; corte sugerido: ${h.label(cut.from)} → ${h.label(cut.to)})`
                  : `Ciclo proibido em ${where}: ${names} (corte sugerido: ${h.label(cut.from)} → ${h.label(cut.to)})`,
                from: cut.from,
                to: cut.to,
                cycle: [...cycle.members],
              },
              edge.kind,
              edge.locations,
            );
          }
        }
      }
    }
  }
  const seenLoc = (v: Violation) => {
    const seen = new Set<string>();
    v.locations = v.locations
      .filter((l) => {
        const k = `${l.file}:${l.line}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    v.kinds.sort();
    return v;
  };
  return [...byKey.values()]
    .map(seenLoc)
    .sort(
      (a, b) =>
        (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) ||
        (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) ||
        (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
    );
}

export function violationKey(v: Violation): string {
  return `rule:${v.rule}:${v.from}>${v.to}`;
}
