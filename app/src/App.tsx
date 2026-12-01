import { useCallback, useEffect, useMemo, useState } from 'react';

import { allCycles } from '../../core/analysis/cycles.js';
import { computeExcess } from '../../core/analysis/excess.js';
import { Hierarchy, type EdgeFilter } from '../../core/analysis/hierarchy.js';
import { checkRules, effectiveRules, type Violation } from '../../core/analysis/rules.js';
import { applyActions, planMarkdown, summarize, type SimAction } from '../../core/analysis/simulate.js';
import type { UiPayload } from '../../core/model/payload.js';
import type { SourceLocation } from '../../core/model/types.js';
import { download, openInEditor, rescan } from './lib/data.js';
import { autoFocus, expandAll, initialExpansion, LevelCache } from './lib/derive.js';
import { Details } from './panels/Details.js';
import { Findings } from './panels/Findings.js';
import { McpDialog } from './panels/McpDialog.js';
import { Search } from './panels/Search.js';
import { Simulation } from './panels/Simulation.js';
import { Tree } from './panels/Tree.js';
import { History } from './views/History.js';
import { Layers } from './views/Layers.js';
import { LevelMap } from './views/LevelMap.js';
import { Matrix } from './views/Matrix.js';
import { Neighborhood } from './views/Neighborhood.js';

type View = 'matrix' | 'map' | 'graph' | 'layers' | 'history';
type Tab = 'details' | 'findings' | 'simulation';

const VIEWS: { id: View; label: string }[] = [
  { id: 'matrix', label: 'Matriz' },
  { id: 'map', label: 'Mapa nivelado' },
  { id: 'graph', label: 'Vizinhança' },
  { id: 'layers', label: 'Camadas' },
  { id: 'history', label: 'Evolução' },
];

export function App({ initial }: { initial: UiPayload }) {
  const [payload, setPayload] = useState(initial);
  const [actions, setActions] = useState<SimAction[]>([]);
  const [simulating, setSimulating] = useState(false);
  const [view, setView] = useState<View>(
    initial.view === 'history' && initial.history ? 'history' : 'matrix',
  );
  const [tab, setTab] = useState<Tab>('findings');
  const [selected, setSelected] = useState<string | undefined>();
  const [cell, setCell] = useState<{ from: string; to: string } | undefined>();
  const [typeOnly, setTypeOnly] = useState(true);
  const [showExternal, setShowExternal] = useState(false);
  const [searching, setSearching] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();

  const config = payload.config;
  const sim = useMemo(
    () => applyActions(payload.model, simulating ? actions : []),
    [payload.model, actions, simulating],
  );
  const model = sim.model;
  const h = useMemo(() => new Hierarchy(model), [model]);

  const [focus, setFocus] = useState(h.root);
  const [mapFocus, setMapFocus] = useState(() => autoFocus(h, h.root));
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    initialExpansion(new Hierarchy(initial.model), new Hierarchy(initial.model).root),
  );
  const [treeOpen, setTreeOpen] = useState<Set<string>>(
    () => new Set(new Hierarchy(initial.model).childrenOf('@workspace')),
  );

  const structural: EdgeFilter = useMemo(
    () => ({ includeTypeOnly: config.analysis?.typeOnlyInCycles ?? false }),
    [config],
  );
  const edgeFilter: EdgeFilter = useMemo(() => ({ includeTypeOnly: typeOnly }), [typeOnly]);
  const levels = useMemo(() => new LevelCache(h, structural), [h, structural]);
  const ruleSet = useMemo(() => effectiveRules(config), [config]);
  const cycles = useMemo(() => allCycles(h, structural), [h, structural]);
  const violations = useMemo(() => checkRules(h, ruleSet), [h, ruleSet]);
  const excess = useMemo(
    () => computeExcess(h, config.excess ?? {}, structural).filter((e) => e.excess > 0),
    [h, config, structural],
  );
  const tangled = useMemo(() => {
    const set = new Set<string>();
    for (const c of cycles) for (const m of c.members) for (const id of [m, ...h.ancestors(m)]) set.add(id);
    return set;
  }, [cycles, h]);

  const before = useMemo(
    () => (simulating ? summarize(payload.model, config) : undefined),
    [simulating, payload.model, config],
  );
  const after = useMemo(
    () => (simulating ? summarize(model, config) : undefined),
    [simulating, model, config],
  );

  // nós sumidos após uma simulação (ex.: renomeados) não podem ficar selecionados
  useEffect(() => {
    if (selected && !h.get(selected)) setSelected(undefined);
    if (cell && (!h.get(cell.from) || !h.get(cell.to))) setCell(undefined);
    if (!h.get(focus)) setFocus(h.root);
    if (!h.get(mapFocus)) setMapFocus(autoFocus(h, h.root));
  }, [h, selected, cell, focus, mapFocus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const reveal = useCallback(
    (id: string) => {
      const ancestors = h.ancestors(id);
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const a of ancestors) if (a !== focus) next.add(a);
        return next;
      });
      setTreeOpen((prev) => new Set([...prev, ...ancestors]));
      if (!h.isAncestorOrSelf(focus, id)) setFocus(h.root);
    },
    [h, focus],
  );

  const selectNode = useCallback(
    (id: string) => {
      setSelected(id);
      setCell(undefined);
      setTab((t) => (t === 'simulation' ? t : 'details'));
      reveal(id);
      const parent = h.parentOf(id);
      if (view === 'map' && parent !== undefined && !h.isAncestorOrSelf(mapFocus, id)) setMapFocus(parent);
    },
    [reveal, h, view, mapFocus],
  );

  const selectCell = useCallback(
    (from: string, to: string) => {
      setCell({ from, to });
      setSelected(undefined);
      setTab((t) => (t === 'simulation' ? t : 'details'));
      reveal(from);
      reveal(to);
    },
    [reveal],
  );

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleTree = useCallback((id: string) => {
    setTreeOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const open = useCallback(
    (loc: SourceLocation) => {
      if (payload.mode !== 'live') return;
      openInEditor(loc).catch((e: unknown) => {
        setMessage(e instanceof Error ? e.message : String(e));
      });
    },
    [payload.mode],
  );

  const addAction = (action: SimAction) => {
    setSimulating(true);
    setActions((a) => [...a, action]);
    setTab('simulation');
  };

  const exportPlan = () => {
    if (!before || !after) return;
    download('structcraft-plano.md', planMarkdown(sim.results, before, after), 'text/markdown');
    download('structcraft-acoes.json', `${JSON.stringify(actions, null, 2)}\n`, 'application/json');
  };

  const doRescan = async () => {
    setBusy(true);
    try {
      const next = await rescan();
      setPayload(next);
      setActions([]);
      setMessage('Código reanalisado.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const findingsCount = cycles.length + violations.length;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <strong>{payload.model.workspace}</strong>
          <span>StructCraft {payload.tool.version}</span>
        </div>
        <nav className="views" aria-label="Visões">
          {VIEWS.filter((v) => v.id !== 'history' || payload.history).map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              onClick={() => {
                setView(v.id);
              }}
            >
              {v.label}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="searchhint"
          onClick={() => {
            setSearching(true);
          }}
        >
          Buscar <kbd>Ctrl K</kbd>
        </button>
        <span className="spacer" />
        <label className="toggle">
          <input
            type="checkbox"
            checked={typeOnly}
            onChange={(e) => {
              setTypeOnly(e.target.checked);
            }}
          />
          imports só de tipo
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showExternal}
            onChange={(e) => {
              setShowExternal(e.target.checked);
            }}
          />
          pacotes externos
        </label>
        <button
          type="button"
          className={simulating ? 'btn primary' : 'btn'}
          aria-pressed={simulating}
          onClick={() => {
            setSimulating((s) => !s);
            setTab('simulation');
          }}
        >
          {simulating ? 'Sair da simulação' : 'Simular'}
        </button>
        {payload.mode === 'live' && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMcpOpen(true);
            }}
          >
            Usar no Claude
          </button>
        )}
        {payload.mode === 'live' && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              void doRescan();
            }}
            disabled={busy}
          >
            {busy ? 'Reanalisando…' : 'Reanalisar'}
          </button>
        )}
      </header>

      {simulating ? (
        <div className="simband" role="status">
          <b>Modelo virtual</b>
          <span>
            {actions.length === 0
              ? 'Nenhuma ação aplicada ainda'
              : actions.length === 1
                ? '1 ação aplicada'
                : `${actions.length} ações aplicadas`}
          </span>
          {before && after && (
            <span className="metrics">
              <Metric label="Ciclos" before={before.cycles} after={after.cycles} />
              <Metric label="Violações" before={before.violations} after={after.violations} />
              <Metric label="Excesso" before={before.excessTotal} after={after.excessTotal} />
            </span>
          )}
          <span className="spacer" />
          {message && <span>{message}</span>}
        </div>
      ) : (
        <div style={{ gridColumn: '1 / -1', height: 0 }} aria-live="polite">
          {message && <span className="sr-only">{message}</span>}
        </div>
      )}

      <aside className="pane left" aria-label="Árvore">
        <Tree
          h={h}
          tangled={tangled}
          selected={selected}
          open={treeOpen}
          showExternal={showExternal}
          onToggle={toggleTree}
          onSelect={selectNode}
        />
      </aside>

      <main className="center">
        {view === 'matrix' && (
          <>
            <div className="crumbs">
              {[...h.ancestors(focus)]
                .reverse()
                .concat(focus)
                .map((id, i) => (
                  <span key={id}>
                    {i > 0 && <span aria-hidden="true"> / </span>}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setFocus(id);
                      }}
                    >
                      {h.label(id)}
                    </button>
                  </span>
                ))}
              <span className="spacer" />
              <button
                type="button"
                className="link"
                onClick={() => {
                  setExpanded((prev) => new Set([...prev, ...expandAll(h, focus)]));
                }}
              >
                Expandir tudo
              </button>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setExpanded(initialExpansion(h, focus));
                }}
              >
                Recolher
              </button>
              {selected && h.isComposite(selected) && selected !== focus && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setFocus(selected);
                  }}
                >
                  Focar em {h.label(selected)}
                </button>
              )}
            </div>
            <div className="view-body">
              <Matrix
                h={h}
                levels={levels}
                edgeFilter={edgeFilter}
                focus={focus}
                expanded={expanded}
                showExternal={showExternal}
                selected={selected}
                selectedCell={cell}
                onToggle={toggleExpanded}
                onSelectNode={selectNode}
                onSelectCell={selectCell}
              />
            </div>
          </>
        )}
        {view === 'map' && (
          <LevelMap
            h={h}
            levels={levels}
            edgeFilter={edgeFilter}
            focus={mapFocus}
            showExternal={showExternal}
            selected={selected}
            onSelectNode={selectNode}
            onFocus={setMapFocus}
          />
        )}
        {view === 'graph' && (
          <div className="view-body">
            <Neighborhood
              h={h}
              edgeFilter={edgeFilter}
              node={selected ?? cell?.from}
              showExternal={showExternal}
              onSelectNode={selectNode}
            />
          </div>
        )}
        {view === 'layers' && (
          <div className="view-body">
            <Layers
              h={h}
              ruleSet={ruleSet}
              usingDefaults={config.layers === undefined}
              violations={violations}
              onSelectViolation={(v: Violation) => {
                selectCell(v.from, v.to);
              }}
            />
          </div>
        )}
        {view === 'history' && payload.history && (
          <div className="view-body">
            <History series={payload.history} />
          </div>
        )}
      </main>

      <aside className="pane right" aria-label="Painel lateral">
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'details'}
            onClick={() => {
              setTab('details');
            }}
          >
            Detalhes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'findings'}
            onClick={() => {
              setTab('findings');
            }}
          >
            Achados{findingsCount > 0 && <span className="count">{findingsCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'simulation'}
            onClick={() => {
              setTab('simulation');
            }}
          >
            Simulação
          </button>
        </div>
        {tab === 'details' && (
          <Details
            h={h}
            edgeFilter={edgeFilter}
            node={selected}
            cell={cell}
            cycles={cycles}
            violations={violations}
            live={payload.mode === 'live'}
            simulating={simulating}
            onSelectNode={selectNode}
            onOpen={open}
            onSimulateCut={(from, to) => {
              addAction({ type: 'cut', from, to });
            }}
          />
        )}
        {tab === 'findings' && (
          <Findings
            h={h}
            cycles={cycles}
            violations={violations}
            excess={excess}
            extraction={model.findings}
            onSelectNode={selectNode}
            onSelectCell={selectCell}
            onOpen={open}
            live={payload.mode === 'live'}
          />
        )}
        {tab === 'simulation' && (
          <Simulation
            h={h}
            selected={selected}
            results={sim.results}
            onAdd={addAction}
            onUndo={() => {
              setActions((a) => a.slice(0, -1));
            }}
            onClear={() => {
              setActions([]);
            }}
            onExport={exportPlan}
          />
        )}
      </aside>

      {mcpOpen && (
        <McpDialog
          onClose={() => {
            setMcpOpen(false);
          }}
        />
      )}

      {searching && (
        <Search
          h={h}
          onClose={() => {
            setSearching(false);
          }}
          onPick={(id) => {
            setSearching(false);
            selectNode(id);
          }}
        />
      )}
    </div>
  );
}

function Metric({ label, before, after }: { label: string; before: number; after: number }) {
  const delta = Math.round((after - before) * 100) / 100;
  const cls = delta < 0 ? 'better' : delta > 0 ? 'worse' : '';
  return (
    <span>
      {label} <b>{before}</b> → <b className={cls}>{after}</b>
    </span>
  );
}
