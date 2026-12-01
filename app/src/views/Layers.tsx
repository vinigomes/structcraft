import { useMemo } from 'react';

import type { Hierarchy } from '../../../core/analysis/hierarchy.js';
import { layerIndex, layerVerdict, type RuleSet, type Violation } from '../../../core/analysis/rules.js';
import { strataColor } from '../lib/derive.js';

interface Props {
  h: Hierarchy;
  ruleSet: RuleSet;
  usingDefaults: boolean;
  violations: Violation[];
  onSelectViolation: (v: Violation) => void;
}

const BAND_H = 64;
const GAP = 34;

/** Diagrama de Camadas: camadas de cima para baixo, com dependências permitidas e violações entre elas. */
export function Layers({ h, ruleSet, usingDefaults, violations, onSelectViolation }: Props) {
  const { layers } = ruleSet;

  const stats = useMemo(() => {
    const files = layers.map(() => 0);
    for (const node of h.nodes.values()) {
      if (node.kind !== 'file') continue;
      const idx = layerIndex(h.pathOf(node.id), layers);
      if (idx >= 0) files[idx] = (files[idx] ?? 0) + 1;
    }
    const flows = new Map<string, { from: number; to: number; weight: number; bad: number }>();
    for (const e of h.model.edges) {
      if (h.repoOf(e.from) !== h.repoOf(e.to)) continue;
      const a = layerIndex(h.pathOf(e.from), layers);
      const b = layerIndex(h.pathOf(e.to), layers);
      if (a < 0 || b < 0 || a === b) continue;
      const key = `${a}>${b}`;
      const f = flows.get(key) ?? { from: a, to: b, weight: 0, bad: 0 };
      f.weight += e.weight;
      if (!layerVerdict(a, b, ruleSet).allowed) f.bad += e.weight;
      flows.set(key, f);
    }
    return { files, flows: [...flows.values()] };
  }, [h, layers, ruleSet]);

  const layerViolations = violations.filter((v) => v.rule.startsWith('layer'));
  const otherViolations = violations.filter((v) => !v.rule.startsWith('layer'));

  if (layers.length === 0)
    return <div className="empty">Nenhuma camada definida. Declare "layers" no structcraft.yml.</div>;

  const width = 820;
  const bandW = 420;
  const bandX = 120;
  const height = 40 + layers.length * (BAND_H + GAP);

  return (
    <div className="svg-scroll">
      <div style={{ display: 'flex', gap: '2rem', padding: '1rem 1.25rem', flexWrap: 'wrap' }}>
        <svg width={width} height={height} role="img" aria-label="Diagrama de camadas">
          <defs>
            <marker
              id="l-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L10,5 L0,10 z" fill="var(--graphite-soft)" />
            </marker>
            <marker
              id="l-arrow-bad"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L10,5 L0,10 z" fill="var(--cinnabar)" />
            </marker>
          </defs>
          {layers.map((layer, i) => {
            const y = 20 + i * (BAND_H + GAP);
            return (
              <g key={layer.name} transform={`translate(${bandX},${y})`}>
                <rect width={bandW} height={BAND_H} rx={4} fill="var(--paper-raised)" stroke="var(--rule)" />
                <rect width={6} height={BAND_H} rx={2} fill={strataColor(layers.length - 1 - i)} />
                <text x={20} y={26} fontSize={16} fontWeight={600} fill="var(--ink)">
                  {layer.name}
                </text>
                <text x={20} y={46} fontSize={12} fill="var(--graphite)">
                  {stats.files[i] ?? 0} arquivos — {layer.match.join(', ')}
                </text>
              </g>
            );
          })}
          {stats.flows.map((f, k) => {
            const down = f.to > f.from;
            const yA = 20 + f.from * (BAND_H + GAP) + (down ? BAND_H : 0);
            const yB = 20 + f.to * (BAND_H + GAP) + (down ? 0 : BAND_H);
            const offset = (k % 5) * 18;
            const x = down ? bandX + bandW + 24 + offset : bandX - 24 - offset;
            const bad = f.bad > 0;
            return (
              <g key={`${f.from}>${f.to}`}>
                <path
                  d={`M${down ? bandX + bandW : bandX},${yA} C${x},${yA} ${x},${yB} ${down ? bandX + bandW : bandX},${yB}`}
                  fill="none"
                  stroke={bad ? 'var(--cinnabar)' : 'var(--graphite-soft)'}
                  strokeWidth={bad ? 2 : 1.3}
                  markerEnd={bad ? 'url(#l-arrow-bad)' : 'url(#l-arrow)'}
                />
                <text
                  x={down ? x + 4 : x - 4}
                  y={(yA + yB) / 2}
                  fontSize={11.5}
                  textAnchor={down ? 'start' : 'end'}
                  fill={bad ? 'var(--cinnabar)' : 'var(--graphite)'}
                >
                  {f.weight}
                </text>
              </g>
            );
          })}
        </svg>
        <div style={{ minWidth: 260, maxWidth: 420 }}>
          <h2 className="panel-title" style={{ paddingLeft: 0 }}>
            {layerViolations.length + otherViolations.length === 0
              ? 'Nenhuma violação'
              : `${layerViolations.length + otherViolations.length} violações`}
          </h2>
          {usingDefaults && (
            <p className="muted" style={{ marginTop: 0 }}>
              Usando as camadas padrão. Declare as suas no structcraft.yml.
            </p>
          )}
          <ul className="list">
            {[...layerViolations, ...otherViolations].map((v) => (
              <li key={`${v.rule}:${v.from}>${v.to}`} className="finding error">
                <div>
                  <div>{v.message}</div>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      onSelectViolation(v);
                    }}
                  >
                    {h.label(v.from)} → {h.label(v.to)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
