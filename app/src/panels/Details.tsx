import { useMemo } from 'react';

import type { Cycle } from '../../../core/analysis/cycles.js';
import { edgeMatches, type EdgeFilter, type Hierarchy } from '../../../core/analysis/hierarchy.js';
import type { Violation } from '../../../core/analysis/rules.js';
import type { SourceLocation } from '../../../core/model/types.js';
import { shortId } from '../lib/derive.js';

interface Props {
  h: Hierarchy;
  edgeFilter: EdgeFilter;
  node: string | undefined;
  cell: { from: string; to: string } | undefined;
  cycles: Cycle[];
  violations: Violation[];
  live: boolean;
  simulating: boolean;
  onSelectNode: (id: string) => void;
  onOpen: (location: SourceLocation) => void;
  onSimulateCut: (from: string, to: string) => void;
}

export function Details(props: Props) {
  if (props.cell) return <CellDetails {...props} cell={props.cell} />;
  if (props.node) return <NodeDetails {...props} node={props.node} />;
  return <div className="empty">Selecione um item na árvore, uma célula da matriz ou uma caixa do mapa.</div>;
}

function Location({
  loc,
  live,
  onOpen,
}: {
  loc: SourceLocation;
  live: boolean;
  onOpen: (l: SourceLocation) => void;
}) {
  const text = `${shortId(loc.file)}:${loc.line}`;
  return (
    <div className="loc">
      {live ? (
        <button
          type="button"
          className="link"
          onClick={() => {
            onOpen(loc);
          }}
          title="Abrir no editor"
        >
          {text}
        </button>
      ) : (
        <button
          type="button"
          className="link"
          title="Copiar caminho"
          onClick={() => {
            void navigator.clipboard.writeText(text);
          }}
        >
          {text}
        </button>
      )}
    </div>
  );
}

function CellDetails({
  h,
  edgeFilter,
  cell,
  live,
  simulating,
  onOpen,
  onSelectNode,
  onSimulateCut,
}: Props & { cell: { from: string; to: string } }) {
  const edges = useMemo(() => {
    const from = new Set(h.leaves(cell.from));
    const to = new Set(h.leaves(cell.to));
    return h.model.edges.filter((e) => edgeMatches(e, edgeFilter) && from.has(e.from) && to.has(e.to));
  }, [h, edgeFilter, cell]);
  const total = edges.reduce((s, e) => s + e.weight, 0);
  return (
    <>
      <div className="section">
        <h3>Dependência</h3>
        <div>
          <button
            type="button"
            className="link"
            onClick={() => {
              onSelectNode(cell.from);
            }}
          >
            {h.label(cell.from)}
          </button>
          <span className="muted"> depende de </span>
          <button
            type="button"
            className="link"
            onClick={() => {
              onSelectNode(cell.to);
            }}
          >
            {h.label(cell.to)}
          </button>
        </div>
        <p className="muted" style={{ margin: '0.35rem 0 0' }}>
          {total} referências em {edges.length} pares de arquivos
        </p>
        <div className="row" style={{ marginTop: '0.6rem' }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onSimulateCut(cell.from, cell.to);
            }}
          >
            {simulating ? 'Simular corte desta dependência' : 'Simular corte'}
          </button>
        </div>
      </div>
      <div className="section">
        <h3>Arestas de origem</h3>
        <ul className="list">
          {edges.slice(0, 300).map((e) => (
            <li key={`${e.from}>${e.to}:${e.kind}`}>
              <div>
                <span className="weight">{e.weight}</span>
                {shortId(e.from)} → {shortId(e.to)} <span className="kinds">({e.kind})</span>
              </div>
              {e.locations.slice(0, 5).map((l) => (
                <Location key={`${l.file}:${l.line}`} loc={l} live={live} onOpen={onOpen} />
              ))}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function NodeDetails({
  h,
  edgeFilter,
  node,
  cycles,
  violations,
  live,
  onOpen,
  onSelectNode,
}: Props & { node: string }) {
  const info = h.get(node);
  const deps = useMemo(() => {
    const inside = new Set(h.leaves(node));
    const out = new Map<string, number>();
    const inc = new Map<string, number>();
    for (const e of h.model.edges) {
      if (!edgeMatches(e, edgeFilter)) continue;
      const fi = inside.has(e.from);
      const ti = inside.has(e.to);
      if (fi && !ti) out.set(e.to, (out.get(e.to) ?? 0) + e.weight);
      if (ti && !fi) inc.set(e.from, (inc.get(e.from) ?? 0) + e.weight);
    }
    const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    return { out: top(out), inc: top(inc), outTotal: out.size, incTotal: inc.size };
  }, [h, edgeFilter, node]);
  if (!info) return null;

  const files = h.leaves(node).filter((l) => h.get(l)?.kind === 'file');
  const loc = files.reduce((s, f) => s + (h.get(f)?.loc ?? 0), 0);
  const myCycles = cycles.filter((c) =>
    c.members.some((m) => h.isAncestorOrSelf(m, node) || h.isAncestorOrSelf(node, m)),
  );
  const myViolations = violations.filter(
    (v) => h.isAncestorOrSelf(node, v.from) || h.isAncestorOrSelf(node, v.to),
  );

  return (
    <>
      <div className="section">
        <h3>
          {info.kind === 'file'
            ? 'Arquivo'
            : info.kind === 'package'
              ? 'Pacote externo'
              : info.kind === 'submodule'
                ? 'Submodule'
                : 'Pasta'}
        </h3>
        <div style={{ fontSize: 'var(--step-1)', fontWeight: 600, overflowWrap: 'anywhere' }}>
          {info.name}
        </div>
        <dl className="kv" style={{ marginTop: '0.5rem' }}>
          <dt>Caminho</dt>
          <dd>{node}</dd>
          {info.kind !== 'package' && (
            <>
              <dt>Arquivos</dt>
              <dd>{files.length}</dd>
              <dt>Linhas</dt>
              <dd>{loc}</dd>
            </>
          )}
          {info.origin && info.origin !== 'local' && (
            <>
              <dt>Origem</dt>
              <dd>{info.origin}</dd>
            </>
          )}
        </dl>
        {info.kind === 'file' && <Location loc={{ file: node, line: 1 }} live={live} onOpen={onOpen} />}
      </div>
      {myCycles.length > 0 && (
        <div className="section">
          <h3>Ciclos</h3>
          <ul className="list">
            {myCycles.slice(0, 10).map((c) => (
              <li key={`${c.parent}:${c.members.join('|')}`} className="finding error">
                <div>
                  {c.members.length} itens em {h.label(c.parent)}; corte sugerido:{' '}
                  {c.cut
                    .slice(0, 2)
                    .map((e) => `${h.label(e.from)} → ${h.label(e.to)}`)
                    .join(', ')}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {myViolations.length > 0 && (
        <div className="section">
          <h3>Violações de regra</h3>
          <ul className="list">
            {myViolations.slice(0, 20).map((v) => (
              <li key={`${v.rule}:${v.from}>${v.to}`} className="finding error">
                <div>
                  {v.message}
                  {v.locations.slice(0, 2).map((l) => (
                    <Location key={`${l.file}:${l.line}`} loc={l} live={live} onOpen={onOpen} />
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DepList title={`Depende de (${deps.outTotal})`} items={deps.out} h={h} onSelectNode={onSelectNode} />
      <DepList title={`Usado por (${deps.incTotal})`} items={deps.inc} h={h} onSelectNode={onSelectNode} />
    </>
  );
}

function DepList({
  title,
  items,
  h,
  onSelectNode,
}: {
  title: string;
  items: [string, number][];
  h: Hierarchy;
  onSelectNode: (id: string) => void;
}) {
  return (
    <div className="section">
      <h3>{title}</h3>
      {items.length === 0 ? (
        <div className="muted">Nenhuma.</div>
      ) : (
        <ul className="list">
          {items.map(([id, w]) => (
            <li key={id}>
              <span className="weight">{w}</span>
              <button
                type="button"
                className="link"
                onClick={() => {
                  onSelectNode(id);
                }}
                title={id}
              >
                {h.get(id)?.external ? h.label(id) : shortId(id)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
