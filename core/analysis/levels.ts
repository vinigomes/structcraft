import { adjacency, aggregateVisible, type Aggregation } from './aggregate.js';
import { feedbackOrder, stronglyConnected } from './cycles.js';
import type { EdgeFilter, Hierarchy } from './hierarchy.js';

export interface LevelInfo {
  node: string;
  /** 0 = não depende de nenhum irmão; maior = mais "consumidor". */
  level: number;
  /** Índice do componente fortemente conexo (nós do mesmo ciclo compartilham). */
  component: number;
}

/**
 * Levelização (Lakos): condensa os ciclos e atribui a cada nó o maior caminho até um nó sem dependências.
 * Retorna em ordem de exibição: do nível mais alto (consumidores, em cima) ao mais baixo (base).
 */
export function levelize(agg: Aggregation): LevelInfo[] {
  const adj = adjacency(agg);
  const components = stronglyConnected(agg.nodes, adj);
  const compOf = new Map<string, number>();
  components.forEach((members, i) => {
    for (const m of members) compOf.set(m, i);
  });

  const compAdj = new Map<number, Set<number>>();
  components.forEach((_, i) => compAdj.set(i, new Set()));
  for (const e of agg.edges) {
    const a = compOf.get(e.from) as number;
    const b = compOf.get(e.to) as number;
    if (a !== b) compAdj.get(a)?.add(b);
  }

  const memo = new Map<number, number>();
  const levelOf = (start: number): number => {
    // Pós-ordem iterativa sobre o DAG de componentes.
    const stack: { c: number; expanded: boolean }[] = [{ c: start, expanded: false }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { c: number; expanded: boolean };
      if (memo.has(top.c)) {
        stack.pop();
        continue;
      }
      const deps = [...(compAdj.get(top.c) ?? [])];
      if (!top.expanded) {
        top.expanded = true;
        for (const d of deps) if (!memo.has(d)) stack.push({ c: d, expanded: false });
        continue;
      }
      stack.pop();
      memo.set(top.c, deps.length === 0 ? 0 : 1 + Math.max(...deps.map((d) => memo.get(d) ?? 0)));
    }
    return memo.get(start) ?? 0;
  };

  // Dentro de cada ciclo, ordena pela heurística de feedback: só as arestas que realmente
  // "voltam" ficam abaixo da diagonal da matriz.
  const rank = new Map<string, number>();
  components.forEach((members) => {
    if (members.length < 2) return;
    const set = new Set(members);
    const order = feedbackOrder(
      members,
      agg.edges.filter((e) => set.has(e.from) && set.has(e.to)),
    );
    order.forEach((n, i) => rank.set(n, i));
  });

  return agg.nodes
    .map((node) => {
      const component = compOf.get(node) as number;
      return { node, level: levelOf(component), component };
    })
    .sort(
      (a, b) =>
        b.level - a.level ||
        a.component - b.component ||
        (rank.get(a.node) ?? 0) - (rank.get(b.node) ?? 0) ||
        (a.node < b.node ? -1 : 1),
    );
}

export function levelizeChildren(h: Hierarchy, parent: string, filter?: EdgeFilter): LevelInfo[] {
  return levelize(aggregateVisible(h, h.childrenOf(parent), filter));
}
