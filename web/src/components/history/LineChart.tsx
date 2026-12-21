import { type MouseEvent, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { fmtN, type Point, ticksFor } from './format.ts';

// The "Daily" / "Cumulative" line charts: two thin lines (streams bright green,
// minutes the same green at half opacity), 3-4 y ticks, x labels ~8 across,
// a hover crosshair with both values, legend dots underneath.
export function LineChart({ title, points, cumulative = false }: { title: string; points: readonly Point[]; cumulative?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 220, PL = 44, PR = 12, PT = 12, PB = 28;
  const rows = points.map((p) => ({ ...p }));
  if (cumulative) { let a = 0, b = 0; for (const r of rows) { a += r.streams; b += r.minutes; r.streams = a; r.minutes = b; } }
  const n = rows.length;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.streams, r.minutes)));
  const ticks = ticksFor(max);
  const top = ticks[ticks.length - 1]!;
  const x = (i: number) => PL + (n > 1 ? (i / (n - 1)) * (W - PL - PR) : (W - PL - PR) / 2);
  const y = (v: number) => PT + (1 - v / top) * (H - PT - PB);
  const path = (k: 'streams' | 'minutes') => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(r[k]).toFixed(1)}`).join(' ');
  const every = Math.max(1, Math.ceil(n / 8));
  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = n > 1 ? Math.round(((px - PL) / (W - PL - PR)) * (n - 1)) : 0;
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const at = hover != null && hover < n ? hover : null;
  const h = at != null ? rows[at]! : null;
  return (
    <div className="sf-chart">
      <div className="sf-chart-head"><h4>{title}</h4></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="sf-chart-svg" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} className="sf-chart-grid" />
            <text x={PL - 8} y={y(v) + 4} className="sf-chart-tick" textAnchor="end">{fmtN(v)}</text>
          </g>
        ))}
        {rows.map((r, i) => (i % every === 0 || i === n - 1) && n > 1 && (
          <text key={r.label} x={x(i)} y={H - 8} className="sf-chart-tick" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{r.label}</text>
        ))}
        {n > 0 && <path d={path('minutes')} className="sf-line minutes" />}
        {n > 0 && <path d={path('streams')} className="sf-line streams" />}
        {h && at != null && (
          <g>
            <line x1={x(at)} x2={x(at)} y1={PT} y2={H - PB} className="sf-crosshair" />
            <circle cx={x(at)} cy={y(h.streams)} r={4} className="sf-dot-streams" />
            <circle cx={x(at)} cy={y(h.minutes)} r={4} className="sf-dot-minutes" />
          </g>
        )}
      </svg>
      {h && at != null && (
        <div className="sf-tip" style={{ left: `${(x(at) / W) * 100}%` }}>
          <b>{h.label}</b>
          <span>{h.streams === 1 ? t('1 stream') : t('{n} streams', { n: fmtN(h.streams) })}</span>
          <span>{h.minutes === 1 ? t('1 minute streamed') : t('{n} minutes streamed', { n: fmtN(h.minutes) })}</span>
        </div>
      )}
      <div className="sf-legend"><span><i className="streams" />{t('streams')}</span><span><i className="minutes" />{t('minutes streamed')}</span></div>
    </div>
  );
}
