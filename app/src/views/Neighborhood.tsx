import { useMemo } from 'react';

import { edgeMatches, type EdgeFilter, type Hierarchy } from '../../../core/analysis/hierarchy.js';

interface Props {
  h: Hierarchy;
  edgeFilter: EdgeFilter;
  node: string | undefined;
  showExternal: boolean;
  onSelectNode: (id: string) => void;
}

const LIMIT = 30;
const BOX_W = 230;
const BOX_H = 26;
const GAP = 8;

/** Mapeia a outra ponta para a mesma profundidade do nó central (arquivo↔arquivo, pasta↔pasta). */
function atDepth(h: Hierarchy, id: string, depth: number): string {
  const chain = [id, ...h.ancestors(id)].reverse();
  return chain[Math.min(depth, chain.length - 1)] ?? id;
}

/** Vizinhança: quem usa o nó (esquerda), o nó (centro) e do que ele depende (direita). */
export function Neighborhood({ h, edgeFilter, node, showExternal, onSelectNode }: Props) {
  const data = useMemo(() => {
    if (!node || !h.get(node)) return null;
    const depth = h.depth(node);
    const inside = new Set(h.leaves(node));
    const out = new Map<string, number>();
    const inc = new Map<string, number>();
    for (const e of h.model.edges) {
      if (!edgeMatches(e, edgeFilter)) continue;
      const fromIn = inside.has(e.from);
      const toIn = inside.has(e.to);
      if (fromIn === toIn) continue;
      if (fromIn) {
        if (!showExternal && h.get(e.to)?.external) continue;
        const k = atDepth(h, e.to, depth);
        out.set(k, (out.get(k) ?? 0) + e.weight);
      } else {
        const k = atDepth(h, e.from, depth);
        inc.set(k, (inc.get(k) ?? 0) + e.weight);
      }
    }
    const sort = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    return { out: sort(out), inc: sort(inc) };
  }, [h, edgeFilter, node, showExternal]);

  if (!node || !data)
    return (
      <div className="empty">
        Selecione um item na árvore ou na matriz para ver quem ele usa e quem o usa.
      </div>
    );

  const left = data.inc.slice(0, LIMIT);
  const right = data.out.slice(0, LIMIT);
  const rows = Math.max(left.length, right.length, 1);
  const height = 60 + rows * (BOX_H + GAP) + (data.inc.length > LIMIT || data.out.length > LIMIT ? 24 : 0);
  const width = BOX_W * 3 + 260;
  const cx = BOX_W + 130;
  const cy = 40 + ((rows - 1) * (BOX_H + GAP)) / 2;
  const maxW = Math.max(1, ...left.map((l) => l[1]), ...right.map((r) => r[1]));

  const side = (items: [string, number][], x: number, dir: 'in' | 'out') =>
    items.map(([id, weight], i) => {
      const y = 40 + i * (BOX_H + GAP);
      const fromX = dir === 'in' ? x + BOX_W : cx + BOX_W;
      const toX = dir === 'in' ? cx : x;
      const y1 = dir === 'in' ? y + BOX_H / 2 : cy + BOX_H / 2;
      const y2 = dir === 'in' ? cy + BOX_H / 2 : y + BOX_H / 2;
      const mid = (fromX + toX) / 2;
      return (
        <g key={`${dir}:${id}`}>
          <path
            d={`M${fromX},${y1} C${mid},${y1} ${mid},${y2} ${toX},${y2}`}
            fill="none"
            stroke="var(--select)"
            strokeOpacity={0.25 + 0.5 * (weight / maxW)}
            strokeWidth={1 + 3 * (weight / maxW)}
          />
          <g
            transform={`translate(${x},${y})`}
            style={{ cursor: 'pointer' }}
            role="button"
            tabIndex={0}
            onClick={() => {
              onSelectNode(id);
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') onSelectNode(id);
            }}
          >
            <rect width={BOX_W} height={BOX_H} rx={3} fill="var(--paper-raised)" stroke="var(--rule)" />
            <text x={10} y={17} fontSize={12.5} fill={h.get(id)?.external ? 'var(--graphite)' : 'var(--ink)'}>
              {clip(h.label(id), 28)}
            </text>
            <text x={BOX_W - 8} y={17} fontSize={11.5} fill="var(--graphite)" textAnchor="end">
              {weight}
            </text>
            <title>{id}</title>
          </g>
        </g>
      );
    });

  return (
    <div className="svg-scroll">
      <svg width={width} height={height} role="img" aria-label={`Vizinhança de ${h.label(node)}`}>
        <text x={20} y={22} fontSize={13} fill="var(--graphite)">
          Usado por ({data.inc.length})
        </text>
        <text x={cx + BOX_W * 2 + 20} y={22} fontSize={13} fill="var(--graphite)">
          Depende de ({data.out.length})
        </text>
        {side(left, 20, 'in')}
        {side(right, cx + BOX_W + 130, 'out')}
        <g transform={`translate(${cx},${cy})`}>
          <rect width={BOX_W} height={BOX_H} rx={3} fill="var(--ink)" />
          <text
            x={BOX_W / 2}
            y={17}
            fontSize={13}
            fontWeight={600}
            fill="var(--paper-raised)"
            textAnchor="middle"
          >
            {clip(h.label(node), 30)}
          </text>
        </g>
        {(data.inc.length > LIMIT || data.out.length > LIMIT) && (
          <text x={20} y={height - 8} fontSize={12} fill="var(--graphite)">
            Mostrando os {LIMIT} maiores de cada lado.
          </text>
        )}
      </svg>
    </div>
  );
}

function clip(t: string, n: number) {
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
