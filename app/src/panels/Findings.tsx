import type { Cycle } from '../../../core/analysis/cycles.js';
import type { ExcessEntry } from '../../../core/analysis/excess.js';
import type { Hierarchy } from '../../../core/analysis/hierarchy.js';
import type { Violation } from '../../../core/analysis/rules.js';
import type { Finding, SourceLocation } from '../../../core/model/types.js';
import { shortId } from '../lib/derive.js';

interface Props {
  h: Hierarchy;
  cycles: Cycle[];
  violations: Violation[];
  excess: ExcessEntry[];
  extraction: Finding[];
  onSelectNode: (id: string) => void;
  onSelectCell: (from: string, to: string) => void;
  onOpen: (loc: SourceLocation) => void;
  live: boolean;
}

/** Painel de achados: ciclos, violações, excesso e problemas da extração. */
export function Findings({
  h,
  cycles,
  violations,
  excess,
  extraction,
  onSelectNode,
  onSelectCell,
  onOpen,
  live,
}: Props) {
  const nothing = cycles.length + violations.length + excess.length + extraction.length === 0;
  if (nothing)
    return <div className="empty">Nenhum achado. A estrutura está levelizada e dentro das regras.</div>;
  return (
    <>
      {cycles.length > 0 && (
        <div className="section">
          <h3>Ciclos ({cycles.length})</h3>
          <ul className="list">
            {cycles.map((c) => (
              <li key={`${c.parent}:${c.members.join('|')}`} className="finding error">
                <div>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onSelectNode(c.parent);
                    }}
                  >
                    {c.members.length} itens em {shortId(c.parent) || h.label(c.parent)}
                  </button>
                  <div className="muted">{c.members.map((m) => h.label(m)).join(', ')}</div>
                  {c.cut[0] && (
                    <div>
                      Corte sugerido:{' '}
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          onSelectCell(c.cut[0]?.from ?? '', c.cut[0]?.to ?? '');
                        }}
                      >
                        {h.label(c.cut[0].from)} → {h.label(c.cut[0].to)} ({c.cut[0].weight})
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {violations.length > 0 && (
        <div className="section">
          <h3>Violações de regra ({violations.length})</h3>
          <ul className="list">
            {violations.map((v) => (
              <li key={`${v.rule}:${v.from}>${v.to}`} className={`finding ${v.severity}`}>
                <div>
                  <div>{v.message}</div>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onSelectCell(v.from, v.to);
                    }}
                  >
                    {shortId(v.from)} → {shortId(v.to)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {excess.length > 0 && (
        <div className="section">
          <h3>Excesso de complexidade</h3>
          <ul className="list">
            {excess.slice(0, 15).map((e) => (
              <li key={e.node} className="finding warning">
                <div>
                  <span className="weight">{e.excess}</span>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onSelectNode(e.node);
                    }}
                  >
                    {shortId(e.node) || h.label(e.node)}
                  </button>
                  <div className="muted">
                    {e.width} filhos, {e.internalEdges} dependências internas,{' '}
                    {Math.round(e.tangleRatio * 100)}% em ciclo
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {extraction.length > 0 && (
        <div className="section">
          <h3>Extração ({extraction.length})</h3>
          <ul className="list">
            {extraction.slice(0, 100).map((f, i) => (
              <li key={`${f.kind}:${i}`} className={`finding ${f.severity}`}>
                <div>
                  <div>{f.message}</div>
                  {f.location &&
                    (live ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          if (f.location) onOpen(f.location);
                        }}
                      >
                        {shortId(f.location.file)}:{f.location.line}
                      </button>
                    ) : (
                      <span className="muted">
                        {shortId(f.location.file)}:{f.location.line}
                      </span>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
