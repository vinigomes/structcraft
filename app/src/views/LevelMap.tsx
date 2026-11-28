import { useMemo, useState } from 'react';

import { aggregateChildren } from '../../../core/analysis/aggregate.js';
import type { EdgeFilter, Hierarchy } from '../../../core/analysis/hierarchy.js';
import { strataColor, type LevelCache } from '../lib/derive.js';

interface Props {
  h: Hierarchy;
  levels: LevelCache;
  edgeFilter: EdgeFilter;
  focus: string;
  showExternal: boolean;
  selected: string | undefined;
  onSelectNode: (id: string) => void;
  onFocus: (id: string) => void;
}

interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  level: number;
  tangled: boolean;
  preview: { id: string; level: number; tangled: boolean }[];
}

const ROW_GAP = 46;
const BOX_GAP = 14;
const PAD = 24;
const BOX_H = 92;

/**
 * Mapa Nivelado: os filhos do foco dispostos por nível (consumidores em cima, base embaixo).
 * Por padrão, só as setas que apontam para cima — as que quebram a levelização — aparecem.
 */
export function LevelMap({
  h,
  levels,
  edgeFilter,
  focus,
  showExternal,
  selected,
  onSelectNode,
  onFocus,
}: Props) {
  const [showAll, setShowAll] = useState(false);
  const [width, setWidth] = useState(1100);

  const layout = useMemo(() => {
    const infos = levels.of(focus).filter((l) => showExternal || !h.get(l.node)?.external);
    const byLevel = new Map<number, typeof infos>();
    for (const info of infos) byLevel.set(info.level, [...(byLevel.get(info.level) ?? []), info]);
    const levelKeys = [...byLevel.keys()].sort((a, b) => b - a);

    const boxes: Box[] = [];
    const bands: { level: number; y: number; h: number }[] = [];
    let y = PAD;
    for (const level of levelKeys) {
      const items = byLevel.get(level) ?? [];
      let x = PAD + 56;
      const rowH = BOX_H;
      const bandStart = y;
      for (const info of items) {
        const label = h.label(info.node);
        const w = Math.max(132, Math.min(260, label.length * 7.4 + 36));
        if (x + w > width - PAD && x > PAD + 56) {
          x = PAD + 56;
          y += rowH + BOX_GAP;
        }
        const meta = levels.info(info.node);
        const preview = h.isComposite(info.node)
          ? levels
              .of(info.node)
              .slice(0, 4)
              .map((p) => ({ id: p.node, level: p.level, tangled: levels.info(p.node).tangled }))
          : [];
        boxes.push({ id: info.node, x, y, w, h: rowH, level: info.level, tangled: meta.tangled, preview });
        x += w + BOX_GAP;
      }
      y += rowH;
      bands.push({ level, y: bandStart - 12, h: y - bandStart + 24 });
      y += ROW_GAP;
    }
    return { boxes, bands, height: y };
  }, [h, levels, focus, showExternal, width]);

  const edges = useMemo(() => {
    const agg = aggregateChildren(h, focus, edgeFilter);
    const pos = new Map(layout.boxes.map((b) => [b.id, b]));
    return agg.edges
      .map((e) => ({ e, a: pos.get(e.from), b: pos.get(e.to) }))
      .filter(
        (x): x is { e: (typeof agg.edges)[number]; a: Box; b: Box } => x.a !== undefined && x.b !== undefined,
      )
      .map(({ e, a, b }) => ({ e, a, b, upward: b.level >= a.level }))
      .filter((x) => showAll || x.upward);
  }, [h, focus, edgeFilter, layout, showAll]);

  const crumbs = [...h.ancestors(focus)].reverse().concat(focus);

  return (
    <>
      <div className="crumbs">
        {crumbs.map((id, i) => (
          <span key={id}>
            {i > 0 && <span aria-hidden="true"> / </span>}
            <button
              type="button"
              className="link"
              onClick={() => {
                onFocus(id);
              }}
            >
              {h.label(id)}
            </button>
          </span>
        ))}
        <span className="spacer" />
        <label className="toggle">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => {
              setShowAll(e.target.checked);
            }}
          />
          mostrar também as dependências para baixo
        </label>
      </div>
      <div
        className="view-body"
        ref={(el) => {
          if (el && Math.abs(el.clientWidth - width) > 40) setWidth(el.clientWidth);
        }}
      >
        <div className="svg-scroll">
          {layout.boxes.length === 0 ? (
            <div className="empty">
              Este item não tem filhos. Dê dois cliques numa pasta para entrar nela.
            </div>
          ) : (
            <svg
              width={width}
              height={layout.height}
              role="img"
              aria-label={`Mapa nivelado de ${h.label(focus)}`}
            >
              <defs>
                <marker
                  id="arrow-up"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto"
                >
                  <path d="M0,0 L10,5 L0,10 z" fill="var(--cinnabar)" />
                </marker>
                <marker
                  id="arrow-down"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M0,0 L10,5 L0,10 z" fill="var(--graphite-soft)" />
                </marker>
              </defs>
              {layout.bands.map((band) => (
                <g key={band.level}>
                  <rect x={PAD} y={band.y} width={10} height={band.h} fill={strataColor(band.level)} rx={2} />
                  <text x={PAD + 18} y={band.y + 16} fontSize={12} fill="var(--graphite)">
                    nível {band.level}
                  </text>
                </g>
              ))}
              {edges.map(({ e, a, b, upward }) => {
                const x1 = a.x + a.w / 2;
                const y1 = upward ? a.y : a.y + a.h;
                const x2 = b.x + b.w / 2;
                const y2 = upward ? b.y + b.h : b.y;
                const same = a.level === b.level;
                const d = same
                  ? `M${x1},${a.y} C${x1},${a.y - 34} ${x2},${b.y - 34} ${x2},${b.y}`
                  : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
                return (
                  <path
                    key={`${e.from}>${e.to}`}
                    d={d}
                    fill="none"
                    stroke={upward ? 'var(--cinnabar)' : 'var(--graphite-soft)'}
                    strokeWidth={Math.min(4, 1 + Math.log2(e.weight))}
                    strokeOpacity={upward ? 0.85 : 0.45}
                    markerEnd={upward ? 'url(#arrow-up)' : 'url(#arrow-down)'}
                  >
                    <title>{`${h.label(e.from)} → ${h.label(e.to)}: ${e.weight}`}</title>
                  </path>
                );
              })}
              {layout.boxes.map((box) => (
                <g
                  key={box.id}
                  className={`box${box.id === selected ? ' selected' : ''}${box.tangled ? ' tangled' : ''}`}
                  transform={`translate(${box.x},${box.y})`}
                  style={{ cursor: 'pointer' }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${h.label(box.id)}, nível ${box.level}`}
                  onClick={() => {
                    onSelectNode(box.id);
                  }}
                  onDoubleClick={() => {
                    if (h.isComposite(box.id)) onFocus(box.id);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter') onSelectNode(box.id);
                    if (ev.key === ' ' && h.isComposite(box.id)) onFocus(box.id);
                  }}
                >
                  <rect className="box-rect" width={box.w} height={box.h} rx={4} />
                  <rect width={4} height={box.h} rx={2} fill={strataColor(box.level)} />
                  <text
                    x={14}
                    y={22}
                    fontSize={14}
                    fontWeight={600}
                    fill={box.tangled ? 'var(--cinnabar)' : 'var(--ink)'}
                  >
                    {truncate(h.label(box.id), Math.floor((box.w - 20) / 7.4))}
                  </text>
                  {box.preview.map((p, i) => (
                    <g key={p.id} transform={`translate(14,${38 + i * 13})`}>
                      <rect y={-7} width={6} height={6} rx={1} fill={strataColor(p.level)} />
                      <text x={11} fontSize={11.5} fill={p.tangled ? 'var(--cinnabar)' : 'var(--graphite)'}>
                        {truncate(h.label(p.id), Math.floor((box.w - 34) / 6.3))}
                      </text>
                    </g>
                  ))}
                  {h.isComposite(box.id) && h.childrenOf(box.id).length > 4 && (
                    <text
                      x={box.w - 10}
                      y={box.h - 9}
                      fontSize={11}
                      fill="var(--graphite-soft)"
                      textAnchor="end"
                    >
                      +{h.childrenOf(box.id).length - 4}
                    </text>
                  )}
                </g>
              ))}
            </svg>
          )}
        </div>
      </div>
    </>
  );
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}
