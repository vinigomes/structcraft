import {
  DEFAULT_LAYERS,
  type ForbidRule,
  type LayerConfig,
  type StructcraftConfig,
} from '../model/config.js';
import type { EdgeKind, SourceLocation } from '../model/types.js';
import { globToRegExp, matchAny } from './glob.js';
import type { Hierarchy } from './hierarchy.js';

export const DEFAULT_RULES: ForbidRule[] = [
  {
    forbid: { from: 'src/shared/**', to: 'src/modules/**' },
    reason: 'código compartilhado não pode depender de módulos',
  },
];

export interface Violation {
  /** "layer:<de>><para>", "layer-skip:..." ou "forbid:<índice>". */
  rule: string;
  message: string;
  from: string;
  to: string;
  /** Tipos de aresta envolvidos (import, di-inject…). */
  kinds: EdgeKind[];
  layerFrom?: string;
  layerTo?: string;
  locations: SourceLocation[];
}

export interface RuleSet {
  layers: LayerConfig[];
  rules: ForbidRule[];
  strict: boolean;
}

/** Regras efetivas: as do structcraft.yml ou, na ausência, as padrão. */
export function effectiveRules(config: StructcraftConfig | undefined): RuleSet {
  return {
    layers: config?.layers ?? DEFAULT_LAYERS,
    rules: config?.rules ?? DEFAULT_RULES,
    strict: config?.strict ?? false,
  };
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
  const { layers, rules, strict } = ruleSet;
  const layerCache = new Map<string, number>();
  const layerOf = (id: string) => {
    let idx = layerCache.get(id);
    if (idx === undefined) {
      idx = layerIndex(h.pathOf(id), layers);
      layerCache.set(id, idx);
    }
    return idx;
  };
  const compiled = rules.map((r) => ({
    rule: r,
    from: globToRegExp(r.forbid.from),
    to: globToRegExp(r.forbid.to),
  }));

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
      if (a !== -1 && b !== -1 && a !== b) {
        const la = layers[a]?.name ?? '';
        const lb = layers[b]?.name ?? '';
        if (b < a) {
          push(
            {
              rule: `layer:${la}>${lb}`,
              message: `Camada "${la}" não pode depender da camada superior "${lb}"`,
              from: edge.from,
              to: edge.to,
              layerFrom: la,
              layerTo: lb,
            },
            edge.kind,
            edge.locations,
          );
        } else if (strict && b > a + 1) {
          push(
            {
              rule: `layer-skip:${la}>${lb}`,
              message: `Camada "${la}" pula camadas ao depender de "${lb}" (modo estrito)`,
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
    }

    compiled.forEach(({ rule, from, to }, i) => {
      if (!from.test(fromPath) || !to.test(toPath)) return;
      if (rule.forbid.unlessSameModule && sameRepo) {
        const ma = moduleSegment(rule.forbid.from, fromPath);
        const mb = moduleSegment(rule.forbid.to, toPath);
        if (ma !== undefined && ma === mb) return;
      }
      push(
        {
          rule: `forbid:${i}`,
          message: rule.reason ?? `Dependência proibida: ${rule.forbid.from} → ${rule.forbid.to}`,
          from: edge.from,
          to: edge.to,
        },
        edge.kind,
        edge.locations,
      );
    });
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
