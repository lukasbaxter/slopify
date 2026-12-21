import { N_, t } from '../../lib/i18n.ts';
import type { Stats } from '../../state/history.ts';
import { fmtN } from './format.ts';

// Delta badge next to a stat value: "+18%" green / "-3%" red vs the previous
// window of the same length (stats.fm's mobile cards).
function Delta({ now, before }: { now: number; before: number | null | undefined }) {
  if (before == null || (!before && !now)) return null;
  const pct = before ? Math.round(((now - before) / before) * 100) : 100;
  if (!pct) return <span className="sf-delta zero">0%</span>;
  return <span className={`sf-delta ${pct > 0 ? 'up' : 'down'}`}>{pct > 0 ? '+' : ''}{pct}%</span>;
}

/** The text-only stat cards; while the numbers are on their way, their outlines; or why they did not come. */
export function StatTiles({ stats: st }: { stats: Stats | { error: string } | undefined }) {
  if (!st) {
    return (
      <ul className="sf-stats">
        {[0, 1, 2, 3, 4, 5].map((i) => <li key={i}><div className="sf-skel-row"><span className="sf-skel-text" style={{ width: '50%', height: 28 }} /></div><span className="sf-skel-text" style={{ width: '70%' }} /></li>)}
      </ul>
    );
  }
  if ('error' in st) return <p className="sf-grey">{t('Could not load history: {error}', { error: st.error })}</p>;
  const prev = st.previous;
  const tiles: [label: string, value: number, before: number | null | undefined][] = [
    [N_('streams'), st.streams, prev?.streams],
    [N_('minutes streamed'), st.minutes, prev?.minutes],
    [N_('hours streamed'), Math.round(st.minutes / 60), prev ? Math.round(prev.minutes / 60) : null],
    [N_('days streamed'), st.daysStreamed, prev?.daysStreamed],
    [N_('different tracks'), st.uniqueTracks, prev?.uniqueTracks],
    [N_('different artists'), st.uniqueArtists, prev?.uniqueArtists],
    [N_('different albums'), st.uniqueAlbums, prev?.uniqueAlbums],
  ];
  return (
    <ul className="sf-stats">
      {tiles.map(([label, value, before]) => (
        <li key={label}><h3 className="sf-truncate">{fmtN(value)}<Delta now={value} before={before} /></h3><span className="sf-stat-label">{t(label)}</span></li>
      ))}
    </ul>
  );
}
