// Listening over time (two line charts with the daily averages above them)
// and the two listening clocks.
import { N_, t } from '../../lib/i18n.ts';
import type { Stats } from '../../state/history.ts';
import { bucket, fmtN, hm, streams } from './format.ts';
import { LineChart } from './LineChart.tsx';
import { Section, useRangeText } from './Section.tsx';

// Listening clock: ApexCharts polarArea reproduced in SVG -- 24 equal-angle
// wedges whose radius follows the value, 2px page-colour strokes, 1px spokes,
// no rings, no axis, "13:00 - 14:00: 123 streams" tooltips.
function Clock({ values, format }: { values: readonly number[]; format: (v: number) => string }) {
  const R = 150, C = 160;
  const max = Math.max(1, ...values);
  const pt = (angle: number, r: number): [number, number] => [C + r * Math.cos(angle), C + r * Math.sin(angle)];
  const wedge = (i: number, r: number) => {
    const a0 = -Math.PI / 2 + (i * Math.PI) / 12, a1 = a0 + Math.PI / 12;
    const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r);
    return `M${C} ${C} L${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1} Z`;
  };
  const label = (i: number) => `${String(i).padStart(2, '0')}:00 - ${String((i + 1) % 24).padStart(2, '0')}:00`;
  const hours: [h: number, x: number, y: number][] = [[0, C, 14], [6, 310, C + 4], [12, C, 314], [18, 10, C + 4]];
  return (
    <svg className="sf-clock" viewBox="0 0 320 320" role="img">
      {values.map((_, i) => { const [x, y] = pt(-Math.PI / 2 + (i * Math.PI) / 12, R); return <line key={i} x1={C} y1={C} x2={x} y2={y} className="sf-clock-spoke" />; })}
      {values.map((v, i) => (
        <path key={i} d={wedge(i, Math.max(0, (v / max) * R))} className="sf-clock-wedge"><title>{`${label(i)}: ${format(v)}`}</title></path>
      ))}
      {hours.map(([h, x, y]) => <text key={h} x={x} y={y} className="sf-clock-hour" textAnchor="middle">{h}</text>)}
    </svg>
  );
}

export function Charts({ stats: st }: { stats: Stats }) {
  const desc = useRangeText();
  const days = st.perDay;
  const streamed = days.filter((d) => d.count > 0).length || 1;
  // Granularity follows the range picker: days up to 6 months, weeks for a year, months for lifetime.
  const rows = bucket(days, days.length > 200 ? 'month' : days.length > 60 ? 'week' : 'day');
  return (
    <>
      <Section title={t('Streams and minutes streamed per day')} description={desc(N_('Your listening over time {range}'), N_('Your listening over time'))}>
        <div className="sf-avg-cards">
          <div className="sf-avg-card"><h3>{fmtN(Math.round(st.streams / streamed))}</h3><span>{t('average streams per day')}</span></div>
          <div className="sf-avg-card"><h3>{fmtN(Math.round(st.minutes / streamed))}</h3><span>{t('average minutes per day')}</span></div>
        </div>
        <div className="sf-charts">
          <LineChart title={t('Daily')} points={rows} />
          <LineChart title={t('Cumulative')} points={rows} cumulative />
        </div>
      </Section>
      <Section title={t('Listening clocks')} description={desc(N_('Your listening habits throughout the day {range}'), N_('Your listening habits throughout the day'))}>
        <div className="sf-clocks">
          <div className="sf-clock-box"><Clock values={st.byHour} format={streams} /><p>{t('streams')}</p></div>
          <div className="sf-clock-box"><Clock values={st.byHourSeconds} format={hm} /><p>{t('minutes streamed')}</p></div>
        </div>
      </Section>
    </>
  );
}
