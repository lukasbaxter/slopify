import type { AlbumSummary } from '@slopify/contract';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { intents } from '../../state/session.ts';
import { isMobile, notify } from '../../state/ui.ts';
import { Card } from '../ui/Card.tsx';
import { type ReleaseType, releaseType } from './releaseType.ts';

type Filter = 'all' | 'album' | 'single' | 'ep' | 'compilation';
const FILTER_OF: Record<ReleaseType, Filter> = { Album: 'album', Single: 'single', EP: 'ep', Compilation: 'compilation' };

const open = (album: AlbumSummary) => navigate(to.album(album.id));
const play = (album: AlbumSummary) => void intents.play({ source: { kind: 'album', id: album.id } }).catch((e: unknown) => notify(e instanceof Error ? e.message : String(e)));

/** An artist's own releases, newest first, with a filter per kind of release. */
export function Discography({ albums }: { albums: AlbumSummary[] }) {
  const phone = isMobile.use();
  // Phone: "Popular releases" rows first; the full discography (with its
  // filters) opens behind "See discography".
  const [opened, setOpened] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const all = useMemo(
    () => albums.map((album) => ({ album, type: releaseType(album), year: album.year ? String(album.year) : '' })).sort((a, b) => (b.album.year ?? 0) - (a.album.year ?? 0)),
    [albums],
  );

  // Filtering the discography must not move the page: the section keeps the
  // tallest height it has had for this artist, so a shorter list leaves blank
  // space below instead of pulling the scroll position up.
  const ref = useRef<HTMLElement>(null);
  const [minHeight, setMinHeight] = useState(0);
  // Measure only when the list can actually change size, not every render.
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    if (h > minHeight) setMinHeight(h);
  }, [filter, all.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!all.length) return null;

  // Phone: Spotify's "Popular releases" -- five rows, newest first, then
  // "See discography" reveals the full grid with its filters.
  if (phone && !opened) {
    return (
      <section className="releases">
        <div className="shelf-head"><h2>{t('Popular releases')}</h2></div>
        {all.slice(0, 5).map(({ album, type, year }) => (
          <div key={album.id} className="release " role="button" tabIndex={0}
            onClick={() => open(album)} onKeyDown={(e) => { if (e.key === 'Enter') open(album); }}>
            {album.art
              ? <img src={artUrl(album.art, 160) ?? undefined} alt="" loading="lazy" />
              : <span className="release-ph"><svg viewBox="0 0 16 16" width="28" height="28" fill="currentColor"><path d="M6 3v7.4A2.5 2.5 0 1 0 7.5 12.7V5.2l6-1.5v5.7A2.5 2.5 0 1 0 15 11.7V1.5L6 3z" /></svg></span>}
            <span className="release-text">
              <span className="release-name">{album.title}</span>
              <span className="release-sub">{[year, t(type)].filter(Boolean).join(' • ')}</span>
            </span>
          </div>
        ))}
        <button className="btn-secondary seedisco" onClick={() => setOpened(true)}>{t('See discography')}</button>
      </section>
    );
  }

  const has = (type: ReleaseType) => all.some((x) => x.type === type);
  const pills = ([
    ['all', t('All')],
    has('Album') ? ['album', t('Albums')] : null,
    has('Single') ? ['single', t('Singles')] : null,
    has('EP') ? ['ep', t('EPs')] : null,
    has('Compilation') ? ['compilation', t('Compilations')] : null,
  ] as ([Filter, string] | null)[]).filter((p) => p !== null);
  const shown = all.filter((x) => filter === 'all' || FILTER_OF[x.type] === filter);

  return (
    <section ref={ref} style={minHeight ? { minHeight } : undefined}>
      <div className="shelf-head">
        <h2>{t('Discography')}</h2>
      </div>
      {pills.length > 2 && (
        <div className="disco-filters">
          <div className="pills">
            {pills.map(([k, label]) => (
              <button key={k} className={`pill ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{label}</button>
            ))}
          </div>
        </div>
      )}
      <div className="grid">
        {shown.map(({ album, type, year }) => (
          <Card key={album.id} title={album.title} subtitle={year ? `${year} • ${t(type)}` : t(type)}
            image={artUrl(album.art, 320)} onOpen={() => open(album)} onPlay={() => play(album)} />
        ))}
      </div>
    </section>
  );
}
