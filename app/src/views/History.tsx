import { useMemo, useState } from 'react';

import {
  direction,
  HISTORY_METRICS,
  historyTrend,
  type MetricInfo,
  type TrendDirection,
} from '../../../core/analysis/history.js';
import type { HistoryPoint, HistorySeries } from '../../../core/model/history.js';

interface Props {
  series: HistorySeries;
}

const CHART_W = 300;
const CHART_H = 86;
const PAD_X = 8;
const PAD_Y = 10;

const short = (sha: string): string => sha.slice(0, 7);
const day = (iso: string): string => iso.slice(0, 10);
const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

const DIRECTION_TEXT: Record<TrendDirection, string> = {
  better: 'melhorou',
  worse: 'piorou',
  same: 'igual',
  changed: '',
};

/** Aba Evolução: como ciclos, violações, excesso e tamanho mudaram ao longo dos commits analisados. */
export function History({ series }: Props) {
  const { points } = series;
  const [active, setActive] = useState(points.length - 1);
  const trend = useMemo(() => historyTrend(points), [points]);
  const current = points[Math.min(active, points.length - 1)];
  const first = points[0];
  const last = points[points.length - 1];

  if (!current || !first || !last)
    return (
      <div className="empty">
        Nenhum commit analisado. Rode <code>structcraft history</code> na pasta do projeto.
      </div>
    );

  return (
    <div className="svg-scroll history">
      <div className="history-head">
        <div>
          <h2>Evolução da estrutura</h2>
          <p className="muted">
            {points.length === 1 ? '1 commit' : `${points.length} commits`} de {day(first.date)} a{' '}
            {day(last.date)} · faixa <code>{series.range}</code>
          </p>
        </div>
        <div className="history-commit" aria-live="polite">
          <code>{short(current.sha)}</code> <span className="muted">{day(current.date)}</span>
          <div className="history-subject" title={current.subject}>
            {current.subject}
          </div>
        </div>
      </div>

      <div className="history-grid">
        {HISTORY_METRICS.map((m) => {
          const t = trend.find((x) => x.key === m.key);
          return (
            <section key={m.key} className="history-card" aria-label={m.label}>
              <header>
                <span>{m.label}</span>
                {t && t.direction !== 'same' && (
                  <span className={`delta ${t.direction}`}>
                    {signed(t.delta)} {DIRECTION_TEXT[t.direction]}
                  </span>
                )}
              </header>
              <div className="history-value">{current.metrics[m.key]}</div>
              <Sparkline points={points} metric={m} active={active} onActive={setActive} />
            </section>
          );
        })}
      </div>

      <table className="history-table">
        <thead>
          <tr>
            <th>Commit</th>
            <th>Data</th>
            {HISTORY_METRICS.map((m) => (
              <th key={m.key} className="num">
                {m.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points
            .map((p, i) => ({ p, i }))
            .reverse()
            .map(({ p, i }) => {
              const prev = points[i - 1];
              return (
                <tr
                  key={p.sha}
                  className={i === active ? 'active' : undefined}
                  onClick={() => {
                    setActive(i);
                  }}
                >
                  <td title={p.subject}>
                    <code>{short(p.sha)}</code> <span className="history-subject">{p.subject}</span>
                  </td>
                  <td>{day(p.date)}</td>
                  {HISTORY_METRICS.map((m) => {
                    const value = p.metrics[m.key];
                    const d = prev ? direction(m, prev.metrics[m.key], value) : 'same';
                    return (
                      <td key={m.key} className={`num ${d}`}>
                        {value}
                        {prev && d !== 'same' && (
                          <small> ({signed(Math.round((value - prev.metrics[m.key]) * 100) / 100)})</small>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}

function Sparkline({
  points,
  metric,
  active,
  onActive,
}: {
  points: readonly HistoryPoint[];
  metric: MetricInfo;
  active: number;
  onActive: (i: number) => void;
}) {
  const values = points.map((p) => p.metrics[metric.key]);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const x = (i: number) =>
    points.length === 1 ? CHART_W / 2 : PAD_X + (i * (CHART_W - 2 * PAD_X)) / (points.length - 1);
  const y = (v: number) => CHART_H - PAD_Y - ((v - min) * (CHART_H - 2 * PAD_Y)) / span;
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const tone = metric.better === 'neutral' ? 'neutral' : 'structural';

  return (
    <svg
      className={`sparkline ${tone}`}
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      role="img"
      aria-label={`${metric.label}: de ${values[0] ?? 0} a ${values[values.length - 1] ?? 0}`}
    >
      <line className="baseline" x1={0} x2={CHART_W} y1={y(min)} y2={y(min)} />
      <line className="cursor" x1={x(active)} x2={x(active)} y1={0} y2={CHART_H} />
      <path className="line" d={path} />
      {values.map((v, i) => {
        const p = points[i] as HistoryPoint;
        const prev = values[i - 1];
        const d = prev === undefined ? 'same' : direction(metric, prev, v);
        return (
          <g
            key={p.sha}
            onMouseEnter={() => {
              onActive(i);
            }}
            onClick={() => {
              onActive(i);
            }}
          >
            <title>{`${short(p.sha)} · ${day(p.date)} · ${metric.label}: ${v}\n${p.subject}`}</title>
            <rect
              className="hit"
              x={x(i) - CHART_W / Math.max(points.length, 1) / 2}
              y={0}
              width={CHART_W / Math.max(points.length, 1)}
              height={CHART_H}
            />
            <circle
              className={`dot ${d}${i === active ? ' active' : ''}`}
              cx={x(i)}
              cy={y(v)}
              r={i === active ? 3.5 : 2.2}
            />
          </g>
        );
      })}
    </svg>
  );
}
