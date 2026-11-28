import { DEFAULT_EXCESS } from '../model/config.js';
import { adjacency, aggregateChildren } from './aggregate.js';
import { stronglyConnected } from './cycles.js';
import type { EdgeFilter, Hierarchy } from './hierarchy.js';

export interface ExcessParams {
  width: number;
  fanOut: number;
  alpha: number;
}

export interface ExcessEntry {
  node: string;
  excess: number;
  width: number;
  internalEdges: number;
  tangleRatio: number;
  fanOutAvg: number;
  /** Quanto cada termo contribuiu. */
  parts: { width: number; tangle: number; fanOut: number };
}

const round = (n: number): number => Math.round(n * 100) / 100;

/**
 * Métrica própria de excesso de complexidade (SPEC §6.4) para cada nó composto:
 * excesso = max(0, largura − W) + α · razãoDeEmaranhado · arestasInternas + max(0, fanOutMédio − F).
 */
export function computeExcess(
  h: Hierarchy,
  params: { [K in keyof ExcessParams]?: number | undefined } = {},
  filter?: EdgeFilter,
): ExcessEntry[] {
  const p: ExcessParams = {
    width: params.width ?? DEFAULT_EXCESS.width,
    fanOut: params.fanOut ?? DEFAULT_EXCESS.fanOut,
    alpha: params.alpha ?? DEFAULT_EXCESS.alpha,
  };
  const out: ExcessEntry[] = [];
  for (const node of h.nodes.values()) {
    if (node.external || !h.isComposite(node.id)) continue;
    const agg = aggregateChildren(h, node.id, filter);
    const width = agg.nodes.length;
    const internalEdges = agg.edges.length;
    const tangled = new Set(
      stronglyConnected(agg.nodes, adjacency(agg))
        .filter((c) => c.length > 1)
        .flat(),
    );
    const tangledEdges = agg.edges.filter((e) => tangled.has(e.from) && tangled.has(e.to)).length;
    const tangleRatio = internalEdges === 0 ? 0 : tangledEdges / internalEdges;
    const fanOutAvg = width === 0 ? 0 : internalEdges / width;

    const parts = {
      width: Math.max(0, width - p.width),
      tangle: p.alpha * tangleRatio * internalEdges,
      fanOut: Math.max(0, fanOutAvg - p.fanOut),
    };
    out.push({
      node: node.id,
      excess: round(parts.width + parts.tangle + parts.fanOut),
      width,
      internalEdges,
      tangleRatio: round(tangleRatio),
      fanOutAvg: round(fanOutAvg),
      parts: { width: round(parts.width), tangle: round(parts.tangle), fanOut: round(parts.fanOut) },
    });
  }
  return out.sort((a, b) => b.excess - a.excess || (a.node < b.node ? -1 : 1));
}
