import { useEffect, useMemo, useRef, useState } from 'react';

import { aggregateVisible, pairKey } from '../../../core/analysis/aggregate.js';
import type { EdgeFilter, Hierarchy } from '../../../core/analysis/hierarchy.js';
import { cssColor, cssVar, matrixRows, type LevelCache } from '../lib/derive.js';
import { useThemeVersion } from '../lib/theme.js';

interface Props {
  h: Hierarchy;
  levels: LevelCache;
  edgeFilter: EdgeFilter;
  focus: string;
  expanded: ReadonlySet<string>;
  showExternal: boolean;
  selected: string | undefined;
  selectedCell: { from: string; to: string } | undefined;
  onToggle: (id: string) => void;
  onSelectNode: (id: string) => void;
  onSelectCell: (from: string, to: string) => void;
}

const CELL = 22;
const HEADER = 34;
const GUTTER = 10;
const INDENT = 14;

/**
 * Matriz de dependências hierárquica em canvas, com virtualização (só desenha o que está na tela).
 * Linha depende de coluna. Abaixo da diagonal = dependência "para cima" na ordem levelizada.
 */
export function Matrix(props: Props) {
  const { h, levels, edgeFilter, focus, expanded, showExternal, selected, selectedCell } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewport, setViewport] = useState({ w: 800, h: 600, x: 0, y: 0 });
  const theme = useThemeVersion();
  const [hover, setHover] = useState<{ row: number; col: number; clientX: number; clientY: number } | null>(
    null,
  );

  const rows = useMemo(
    () => matrixRows(h, levels, focus, expanded, showExternal),
    [h, levels, focus, expanded, showExternal],
  );
  const agg = useMemo(
    () =>
      aggregateVisible(
        h,
        rows.filter((r) => !r.header).map((r) => r.id),
        edgeFilter,
      ),
    [h, rows, edgeFilter],
  );
  const maxWeight = useMemo(() => agg.edges.reduce((m, e) => Math.max(m, e.weight), 1), [agg]);

  const labelWidth = useMemo(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return 280;
    ctx.font = `500 13px ${cssVar('--font')}`;
    const widest = rows.reduce(
      (m, r) => Math.max(m, ctx.measureText(h.label(r.id)).width + r.depth * INDENT),
      0,
    );
    return Math.min(420, Math.max(180, Math.ceil(widest) + 64));
  }, [rows, h]);

  const n = rows.length;
  const cols = useMemo(() => rows.filter((r) => !r.header), [rows]);
  /** Índice da coluna de cada linha (−1 para cabeçalhos de grupo). */
  const colOfRow = useMemo(() => {
    let k = 0;
    return rows.map((r) => (r.header ? -1 : k++));
  }, [rows]);
  const m = cols.length;
  const totalW = labelWidth + GUTTER + m * CELL + 24;
  const totalH = HEADER + n * CELL + 24;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setViewport({ w: el.clientWidth, h: el.clientHeight, x: el.scrollLeft, y: el.scrollTop });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, []);

  // ---------- desenho ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.w * dpr);
    canvas.height = Math.floor(viewport.h * dpr);
    canvas.style.width = `${viewport.w}px`;
    canvas.style.height = `${viewport.h}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const c = {
      paper: cssColor('--paper-raised'),
      sunk: cssColor('--paper-sunk'),
      rule: cssColor('--rule'),
      ink: cssColor('--ink'),
      graphite: cssColor('--graphite'),
      soft: cssColor('--graphite-soft'),
      select: cssColor('--select'),
      selectBand: cssColor('--select-band'),
      selectWash: cssColor('--select-wash'),
      cinnabar: cssColor('--cinnabar'),
      cellDown: cssColor('--cell-down'),
      cellUp: cssColor('--cell-up'),
      font: cssVar('--font'),
      strata: [0, 1, 2, 3, 4, 5].map((i) => cssColor(`--strata-${i}`)),
    };

    const ox = labelWidth + GUTTER; // origem da grade
    const oy = HEADER;
    const firstRow = Math.max(0, Math.floor(viewport.y / CELL));
    const lastRow = Math.min(n - 1, Math.ceil((viewport.y + viewport.h - oy) / CELL));
    const firstCol = Math.max(0, Math.floor(viewport.x / CELL));
    const lastCol = Math.min(m - 1, Math.ceil((viewport.x + viewport.w - ox) / CELL));
    const cx = (col: number) => ox + col * CELL - viewport.x;
    const cy = (row: number) => oy + row * CELL - viewport.y;

    ctx.fillStyle = c.paper;
    ctx.fillRect(0, 0, viewport.w, viewport.h);

    const selectedRow = selected ? rows.findIndex((r) => r.id === selected) : -1;
    const selectedCol = selectedRow >= 0 ? (colOfRow[selectedRow] ?? -1) : -1;
    const cellRow = selectedCell ? rows.findIndex((r) => r.id === selectedCell.from) : -1;
    const cellCol = selectedCell ? cols.findIndex((r) => r.id === selectedCell.to) : -1;

    // faixas da linha/coluna selecionada
    if (selectedRow >= 0) {
      ctx.fillStyle = c.selectBand;
      ctx.fillRect(ox - viewport.x, cy(selectedRow), m * CELL, CELL);
      if (selectedCol >= 0) ctx.fillRect(cx(selectedCol), oy - viewport.y, CELL, n * CELL);
    }

    // células
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 11px ${c.font}`;
    for (let r = firstRow; r <= lastRow; r++) {
      const rowInfo = rows[r];
      if (rowInfo === undefined) continue;
      const rowId = rowInfo.id;
      if (rowInfo.header) {
        ctx.fillStyle = c.sunk;
        ctx.fillRect(cx(firstCol), cy(r), (lastCol - firstCol + 1) * CELL, CELL);
        continue;
      }
      const k = colOfRow[r] ?? -1;
      for (let col = firstCol; col <= lastCol; col++) {
        const x = cx(col);
        const y = cy(r);
        if (k === col) {
          ctx.fillStyle = c.ink;
          ctx.fillRect(x + 6, y + 6, CELL - 12, CELL - 12);
          continue;
        }
        const colId = cols[col]?.id;
        if (colId === undefined) continue;
        const e = agg.byPair.get(pairKey(rowId, colId));
        if (!e) continue;
        const upward = col < k;
        const t = Math.log(1 + e.weight) / Math.log(1 + maxWeight);
        ctx.fillStyle = upward ? c.cellUp : c.cellDown;
        ctx.globalAlpha = upward ? 0.18 + 0.6 * t : 0.08 + 0.42 * t;
        ctx.fillRect(x + 1, y + 1, CELL - 2, CELL - 2);
        ctx.globalAlpha = 1;
        ctx.fillStyle = upward || t > 0.6 ? '#fff' : c.ink;
        ctx.fillText(e.weight > 999 ? '1k+' : String(e.weight), x + CELL / 2, y + CELL / 2 + 0.5);
      }
    }

    // grade fina
    ctx.strokeStyle = c.sunk;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let r = firstRow; r <= lastRow + 1; r++) {
      const y = Math.round(cy(r)) + 0.5;
      ctx.moveTo(ox, y);
      ctx.lineTo(Math.min(viewport.w, cx(m)), y);
    }
    for (let col = firstCol; col <= lastCol + 1; col++) {
      const x = Math.round(cx(col)) + 0.5;
      ctx.moveTo(x, oy);
      ctx.lineTo(x, Math.min(viewport.h, cy(n)));
    }
    ctx.stroke();

    // blocos dos grupos expandidos (contorno na diagonal)
    const spans = new Map<string, { start: number; end: number; depth: number }>();
    rows.forEach((row, i) => {
      if (row.header) spans.set(row.id, { start: i, end: i, depth: row.groups.length });
      row.groups.forEach((g, depth) => {
        const s = spans.get(g);
        if (s) s.end = i;
        else spans.set(g, { start: i, end: i, depth });
      });
    });
    ctx.strokeStyle = c.graphite;
    for (const s of spans.values()) {
      // colunas de dados cobertas pelo grupo
      let c0 = -1;
      let c1 = -1;
      for (let i = s.start; i <= s.end; i++) {
        const k = colOfRow[i] ?? -1;
        if (k < 0) continue;
        if (c0 < 0) c0 = k;
        c1 = k;
      }
      if (c0 < 0) continue;
      ctx.lineWidth = s.depth === 0 ? 1.5 : 1;
      ctx.strokeRect(cx(c0) + 0.5, cy(s.start) + 0.5, (c1 - c0 + 1) * CELL, (s.end - s.start + 1) * CELL);
    }

    // célula selecionada
    if (cellRow >= 0 && cellCol >= 0) {
      ctx.strokeStyle = c.select;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx(cellCol) + 1, cy(cellRow) + 1, CELL - 2, CELL - 2);
    }

    // coluna de rótulos (fixa à esquerda)
    ctx.fillStyle = c.paper;
    ctx.fillRect(0, oy, ox, viewport.h);
    ctx.textAlign = 'left';
    for (let r = firstRow; r <= lastRow; r++) {
      const row = rows[r];
      if (!row) continue;
      const y = cy(r);
      if (r === selectedRow) {
        ctx.fillStyle = c.selectWash;
        ctx.fillRect(0, y, ox, CELL);
      }
      // faixas dos grupos (réguas verticais por profundidade)
      ctx.fillStyle = c.rule;
      row.groups.forEach((_, d) => {
        ctx.fillRect(8 + d * INDENT, y, 1, CELL);
      });
      const x = 10 + row.depth * INDENT;
      ctx.fillStyle = c.soft;
      ctx.font = `400 11px ${c.font}`;
      if (row.composite) ctx.fillText(row.header ? '▾' : '▸', x, y + CELL / 2);
      ctx.fillStyle = row.tangled ? c.cinnabar : c.ink;
      ctx.font = `${row.composite ? 600 : 500} 13px ${c.font}`;
      ctx.fillText(h.label(row.id), x + 12, y + CELL / 2 + 0.5, labelWidth - x - 40);
      // número da linha
      ctx.fillStyle = c.soft;
      ctx.font = `400 11px ${c.font}`;
      ctx.textAlign = 'right';
      const k = colOfRow[r] ?? -1;
      if (k >= 0) ctx.fillText(String(k + 1), labelWidth - 4, y + CELL / 2 + 0.5);
      ctx.textAlign = 'left';
      // gutter de estratos: cor = nível dentro do pai; entalhe cinábrio = ciclo com irmãos
      ctx.fillStyle = c.strata[Math.min(row.level, 5)] ?? c.soft;
      ctx.fillRect(labelWidth + 2, y + 1, GUTTER - 4, CELL - 2);
      if (row.tangled) {
        ctx.fillStyle = c.cinnabar;
        ctx.fillRect(labelWidth + 2, y + CELL / 2 - 3, GUTTER - 4, 6);
      }
    }

    // cabeçalho (fixo no topo): números das colunas
    ctx.fillStyle = c.paper;
    ctx.fillRect(0, 0, viewport.w, oy);
    ctx.strokeStyle = c.rule;
    ctx.beginPath();
    ctx.moveTo(0, oy - 0.5);
    ctx.lineTo(viewport.w, oy - 0.5);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.font = `500 11px ${c.font}`;
    const step = Math.max(1, Math.ceil((ctx.measureText(String(m)).width + 6) / CELL));
    for (let col = firstCol; col <= lastCol; col++) {
      if (col % step !== 0 && col !== selectedCol) continue;
      ctx.fillStyle = col === selectedCol ? c.select : c.graphite;
      ctx.fillText(String(col + 1), cx(col) + CELL / 2, oy - 11);
    }
    ctx.fillStyle = c.paper;
    ctx.fillRect(0, 0, ox, oy - 1);
    ctx.textAlign = 'left';
    ctx.fillStyle = c.graphite;
    ctx.font = `500 12px ${c.font}`;
    ctx.fillText(`${agg.nodes.length} itens, ${agg.edges.length} dependências`, 10, oy - 12);
  }, [viewport, rows, cols, colOfRow, agg, maxWeight, labelWidth, n, m, h, selected, selectedCell, theme]);

  // ---------- interação ----------
  const hit = (clientX: number, clientY: number) => {
    const el = scrollRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + viewport.x;
    const y = clientY - rect.top + viewport.y;
    const localX = clientX - rect.left;
    const row = Math.floor((y - HEADER) / CELL);
    if (clientY - rect.top < HEADER || row < 0 || row >= n) return null;
    if (localX < labelWidth + GUTTER) return { row, col: -1 };
    const col = Math.floor((x - labelWidth - GUTTER) / CELL);
    if (col < 0 || col >= m) return null;
    return { row, col };
  };

  const onClick = (e: React.MouseEvent) => {
    const target = hit(e.clientX, e.clientY);
    if (!target) return;
    const row = rows[target.row];
    if (!row) return;
    if (target.col === -1) {
      if (row.composite) props.onToggle(row.id);
      props.onSelectNode(row.id);
      return;
    }
    const col = cols[target.col];
    if (col && !row.header && agg.byPair.has(pairKey(row.id, col.id))) props.onSelectCell(row.id, col.id);
  };

  const hovered = (() => {
    if (!hover) return null;
    const row = rows[hover.row];
    if (!row) return null;
    if (hover.col === -1) return `${row.id}\nNível ${row.level}${row.tangled ? ', em ciclo com irmãos' : ''}`;
    const col = cols[hover.col];
    if (!col || row.header || col.id === row.id) return null;
    const e = agg.byPair.get(pairKey(row.id, col.id));
    const back = agg.byPair.get(pairKey(col.id, row.id));
    if (!e && !back) return null;
    const parts: string[] = [];
    if (e) parts.push(`${h.label(row.id)} → ${h.label(col.id)}: ${e.weight} (${e.kinds.join(', ')})`);
    if (back) parts.push(`${h.label(col.id)} → ${h.label(row.id)}: ${back.weight}`);
    return parts.join('\n');
  })();

  if (n === 0) return <div className="empty">Nada para mostrar aqui. Escolha outra pasta na árvore.</div>;

  return (
    <>
      <div
        ref={scrollRef}
        className="matrix-scroll"
        role="grid"
        aria-label="Matriz de dependências"
        aria-rowcount={n}
        tabIndex={0}
        onClick={onClick}
        onMouseMove={(e) => {
          const t = hit(e.clientX, e.clientY);
          setHover(t ? { ...t, clientX: e.clientX, clientY: e.clientY } : null);
        }}
        onMouseLeave={() => {
          setHover(null);
        }}
      >
        <div style={{ width: totalW, height: totalH, position: 'relative' }}>
          <canvas ref={canvasRef} className="matrix-canvas" />
        </div>
      </div>
      {hovered && hover && (
        <div
          className="tooltip"
          style={{ left: hover.clientX + 14, top: hover.clientY + 14, whiteSpace: 'pre-line' }}
        >
          {hovered}
        </div>
      )}
      <div className="matrix-legend" aria-hidden="true">
        <span>
          <span
            className="swatch"
            style={{ background: 'color-mix(in srgb, var(--cell-down) 40%, transparent)' }}
          />
          linha depende da coluna
        </span>
        <span>
          <span
            className="swatch"
            style={{ background: 'color-mix(in srgb, var(--cell-up) 70%, transparent)' }}
          />
          dependência para cima (ciclo)
        </span>
        <span>
          <span className="swatch" style={{ background: 'var(--strata-0)' }} />
          <span className="swatch" style={{ background: 'var(--strata-3)' }} />
          <span className="swatch" style={{ background: 'var(--strata-5)' }} />
          nível
        </span>
      </div>
    </>
  );
}
