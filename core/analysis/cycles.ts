import { adjacency, aggregateChildren, pairKey, type AggregatedEdge, type Aggregation } from './aggregate.js';
import type { EdgeFilter, Hierarchy } from './hierarchy.js';

/** Componentes fortemente conexos (Tarjan, iterativo para não estourar a pilha). Ordem determinística. */
export function stronglyConnected(nodes: readonly string[], adj: Map<string, string[]>): string[][] {
  let index = 0;
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];

  for (const start of nodes) {
    if (indexOf.has(start)) continue;
    const work: { node: string; next: number }[] = [{ node: start, next: 0 }];
    indexOf.set(start, index);
    low.set(start, index);
    index++;
    stack.push(start);
    onStack.add(start);

    while (work.length > 0) {
      const frame = work[work.length - 1] as { node: string; next: number };
      const succ = adj.get(frame.node) ?? [];
      if (frame.next < succ.length) {
        const w = succ[frame.next++] as string;
        if (!indexOf.has(w)) {
          indexOf.set(w, index);
          low.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          work.push({ node: w, next: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.node, Math.min(low.get(frame.node) as number, indexOf.get(w) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent)
        low.set(parent.node, Math.min(low.get(parent.node) as number, low.get(frame.node) as number));
      if (low.get(frame.node) === indexOf.get(frame.node)) {
        const component: string[] = [];
        let w: string;
        do {
          w = stack.pop() as string;
          onStack.delete(w);
          component.push(w);
        } while (w !== frame.node);
        result.push(component.sort());
      }
    }
  }
  return result.sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1));
}

export interface Cycle {
  /** Nó cujos filhos formam o ciclo. */
  parent: string;
  members: string[];
  edges: AggregatedEdge[];
  /** Arestas sugeridas para corte (menor peso que quebra o ciclo — heurística Eades–Lin–Smyth). */
  cut: AggregatedEdge[];
}

/**
 * Ordenação heurística de feedback arc set (Eades, Lin & Smyth, 1993), com pesos.
 * Arestas que "voltam" na ordem resultante formam o conjunto de corte sugerido.
 */
export function feedbackOrder(members: readonly string[], edges: readonly AggregatedEdge[]): string[] {
  const remaining = new Set(members);
  const outW = new Map<string, Map<string, number>>();
  const inW = new Map<string, Map<string, number>>();
  for (const m of members) {
    outW.set(m, new Map());
    inW.set(m, new Map());
  }
  for (const e of edges) {
    outW.get(e.from)?.set(e.to, e.weight);
    inW.get(e.to)?.set(e.from, e.weight);
  }
  const sum = (m: Map<string, number> | undefined) => {
    let s = 0;
    for (const [k, v] of m ?? []) if (remaining.has(k)) s += v;
    return s;
  };
  const hasAny = (m: Map<string, number> | undefined) =>
    [...(m ?? new Map<string, number>()).keys()].some((k) => remaining.has(k));

  const left: string[] = [];
  const right: string[] = [];
  while (remaining.size > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of [...remaining].sort()) {
        if (!hasAny(outW.get(n))) {
          right.unshift(n);
          remaining.delete(n);
          changed = true;
        } else if (!hasAny(inW.get(n))) {
          left.push(n);
          remaining.delete(n);
          changed = true;
        }
      }
    }
    if (remaining.size === 0) break;
    let best: string | undefined;
    let bestScore = -Infinity;
    for (const n of [...remaining].sort()) {
      const score = sum(outW.get(n)) - sum(inW.get(n));
      if (score > bestScore) {
        best = n;
        bestScore = score;
      }
    }
    if (best === undefined) break;
    left.push(best);
    remaining.delete(best);
  }
  return [...left, ...right];
}

function cyclesIn(parent: string, agg: Aggregation): Cycle[] {
  const components = stronglyConnected(agg.nodes, adjacency(agg)).filter((c) => c.length > 1);
  return components.map((members) => {
    const set = new Set(members);
    const edges = agg.edges.filter((e) => set.has(e.from) && set.has(e.to));
    const order = feedbackOrder(members, edges);
    const position = new Map(order.map((n, i) => [n, i]));
    const cut = edges
      .filter((e) => (position.get(e.from) ?? 0) > (position.get(e.to) ?? 0))
      .sort((a, b) => a.weight - b.weight || (a.from < b.from ? -1 : 1));
    return { parent, members, edges, cut };
  });
}

/** Ciclos entre os filhos de um nó. */
export function cyclesUnder(h: Hierarchy, parent: string, filter?: EdgeFilter): Cycle[] {
  return cyclesIn(parent, aggregateChildren(h, parent, filter));
}

/** Ciclos em todos os níveis da hierarquia (cada nó composto), ordenados por pai. */
export function allCycles(h: Hierarchy, filter?: EdgeFilter, scope?: string): Cycle[] {
  const out: Cycle[] = [];
  const stack = [scope ?? h.root];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (!h.isComposite(id)) continue;
    out.push(...cyclesUnder(h, id, filter));
    for (const child of h.childrenOf(id)) stack.push(child);
  }
  return out.sort((a, b) =>
    a.parent < b.parent ? -1 : a.parent > b.parent ? 1 : (a.members[0] ?? '') < (b.members[0] ?? '') ? -1 : 1,
  );
}

/** Chave estável de um ciclo (para baseline). */
export function cycleKey(cycle: Cycle): string {
  return `cycle:${cycle.parent}:${cycle.members.join('|')}`;
}

export { pairKey };
