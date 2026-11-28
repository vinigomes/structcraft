import type { EdgeKind, ModelEdge } from '../model/types.js';
import { edgeMatches, type EdgeFilter, type Hierarchy } from './hierarchy.js';

export interface AggregatedEdge {
  from: string;
  to: string;
  weight: number;
  kinds: EdgeKind[];
  /** Índices em model.edges das arestas folha que compõem esta (para drill-down). */
  edgeIndexes: number[];
}

export interface Aggregation {
  /** Nós visíveis, na ordem recebida. */
  nodes: string[];
  edges: AggregatedEdge[];
  /** Mapa "from\0to" → aresta agregada. */
  byPair: Map<string, AggregatedEdge>;
}

export const pairKey = (from: string, to: string): string => `${from}\u0000${to}`;

/**
 * Agrega as arestas folha entre um conjunto de nós visíveis (subárvores disjuntas).
 * Arestas dentro de um mesmo nó visível, ou com ponta fora do conjunto, são ignoradas. O(E).
 */
export function aggregateVisible(h: Hierarchy, visible: readonly string[], filter?: EdgeFilter): Aggregation {
  const owner = new Map<string, string>();
  for (const v of visible) for (const leaf of h.leaves(v)) owner.set(leaf, v);

  const byPair = new Map<string, AggregatedEdge>();
  h.model.edges.forEach((edge: ModelEdge, index) => {
    if (!edgeMatches(edge, filter)) return;
    const from = owner.get(edge.from);
    const to = owner.get(edge.to);
    if (from === undefined || to === undefined || from === to) return;
    const key = pairKey(from, to);
    const agg = byPair.get(key);
    if (agg) {
      agg.weight += edge.weight;
      if (!agg.kinds.includes(edge.kind)) agg.kinds.push(edge.kind);
      agg.edgeIndexes.push(index);
    } else {
      byPair.set(key, { from, to, weight: edge.weight, kinds: [edge.kind], edgeIndexes: [index] });
    }
  });

  const edges = [...byPair.values()].sort((a, b) =>
    a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1,
  );
  for (const e of edges) e.kinds.sort();
  return { nodes: [...visible], edges, byPair };
}

/** Agregação entre os filhos diretos de um nó. */
export function aggregateChildren(h: Hierarchy, parent: string, filter?: EdgeFilter): Aggregation {
  return aggregateVisible(h, h.childrenOf(parent), filter);
}

/** Mapa de adjacência (from → [to]) a partir de uma agregação. */
export function adjacency(agg: Aggregation): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const n of agg.nodes) adj.set(n, []);
  for (const e of agg.edges) adj.get(e.from)?.push(e.to);
  return adj;
}
