import { useState } from 'react';

import type { Hierarchy } from '../../../core/analysis/hierarchy.js';
import type { ActionResult, SimAction } from '../../../core/analysis/simulate.js';

interface Props {
  h: Hierarchy;
  selected: string | undefined;
  results: ActionResult[];
  onAdd: (action: SimAction) => void;
  onUndo: () => void;
  onClear: () => void;
  onExport: () => void;
}

function describe(a: SimAction): string {
  switch (a.type) {
    case 'move':
      return `Mover ${a.node} para ${a.to}`;
    case 'rename':
      return `Renomear ${a.node} para ${a.name}`;
    case 'merge':
      return `Mesclar ${a.node} em ${a.into}`;
    case 'extract':
      return `Extrair ${a.nodes.join(', ')} para ${a.to}`;
    case 'cut':
      return `Cortar ${a.from} → ${a.to}`;
  }
}

/** Painel do modo simulação: ações sobre o item selecionado e histórico desfazível. */
export function Simulation({ h, selected, results, onAdd, onUndo, onClear, onExport }: Props) {
  const node = selected ? h.get(selected) : undefined;
  const editable = node !== undefined && !node.external && node.kind !== 'workspace' && node.kind !== 'repo';
  const [mode, setMode] = useState<'move' | 'rename' | 'merge' | 'extract'>('move');
  const [value, setValue] = useState('');
  const folders = [...h.nodes.values()]
    .filter((n) => (n.kind === 'folder' || n.kind === 'repo' || n.kind === 'submodule') && !n.external)
    .map((n) => n.id);

  const submit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!selected || !value.trim()) return;
    const v = value.trim();
    if (mode === 'move') onAdd({ type: 'move', node: selected, to: v });
    if (mode === 'rename') onAdd({ type: 'rename', node: selected, name: v });
    if (mode === 'merge') onAdd({ type: 'merge', node: selected, into: v });
    if (mode === 'extract') onAdd({ type: 'extract', nodes: [selected], to: v });
    setValue('');
  };

  return (
    <>
      <div className="section">
        <h3>Alterar o item selecionado</h3>
        {!editable ? (
          <p className="muted">
            Selecione um arquivo ou pasta. Para cortar uma dependência, clique numa célula da matriz.
          </p>
        ) : (
          <form className="form" onSubmit={submit}>
            <div style={{ overflowWrap: 'anywhere', fontWeight: 600 }}>{selected}</div>
            <div className="views" role="group" aria-label="Tipo de ação">
              {(['move', 'rename', 'merge', 'extract'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m);
                  }}
                  disabled={m === 'merge' && node.kind === 'file'}
                >
                  {{ move: 'Mover', rename: 'Renomear', merge: 'Mesclar', extract: 'Extrair' }[m]}
                </button>
              ))}
            </div>
            <label>
              {mode === 'rename'
                ? 'Novo nome'
                : mode === 'extract'
                  ? 'Nova pasta (repo:caminho)'
                  : 'Pasta de destino (repo:caminho)'}
              <input
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                }}
                list={mode === 'rename' ? undefined : 'sim-folders'}
                placeholder={mode === 'rename' ? node.name : `${h.repoOf(selected ?? '')}:src/...`}
              />
            </label>
            <datalist id="sim-folders">
              {folders.slice(0, 2000).map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <div className="row">
              <button type="submit" className="btn primary" disabled={!value.trim()}>
                Aplicar no modelo virtual
              </button>
            </div>
          </form>
        )}
      </div>
      <div className="section">
        <h3>Ações ({results.length})</h3>
        {results.length === 0 ? (
          <p className="muted">Nenhuma ação ainda. Nada aqui altera o seu código: é só um modelo virtual.</p>
        ) : (
          <ol style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {results.map((r, i) => (
              <li
                key={i}
                style={{ fontSize: 'var(--step--1)', marginBottom: '0.3rem', overflowWrap: 'anywhere' }}
              >
                <span style={r.ok ? undefined : { textDecoration: 'line-through' }}>
                  {describe(r.action)}
                </span>
                {!r.ok && <div className="error-text">{r.error}</div>}
              </li>
            ))}
          </ol>
        )}
        <div className="row" style={{ marginTop: '0.6rem' }}>
          <button type="button" className="btn" onClick={onUndo} disabled={results.length === 0}>
            Desfazer última
          </button>
          <button type="button" className="btn" onClick={onExport} disabled={results.length === 0}>
            Exportar plano
          </button>
          <button type="button" className="btn danger" onClick={onClear} disabled={results.length === 0}>
            Descartar tudo
          </button>
        </div>
      </div>
    </>
  );
}
