import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { isMobile } from '../../state/ui.ts';
import { TrackRow } from '../track/TrackRow.tsx';
import { VirtualList } from '../ui/VirtualList.tsx';
import type { Row } from './useCollection.ts';
import { useReorder } from './useReorder.ts';

const Clock = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8z" /><path d="M8 3.25a.75.75 0 0 1 .75.75v3.25H11a.75.75 0 0 1 0 1.5H7.25V4A.75.75 0 0 1 8 3.25z" /></svg>
);

const words = (row: Row) => `${row.track.title} ${row.track.artists.map((a) => a.name).join(' ')} ${row.track.album.title}`.toLowerCase();

export interface TrackListProps {
  rows: readonly Row[];
  onPlay: (row: Row) => void;
  /** An album's own songs: no cover and no album column, they would all say the same. */
  album?: boolean;
  /** What to say when there are no songs. Null: they are still on their way. */
  empty: string | null;
  /** Only the rows with these words in them. */
  find?: string;
  /** The song a link pointed at: marked out and scrolled into view. */
  highlight?: string | null;
  /** The listener's own playlist: rows can be dragged to a new place and taken out. */
  editable?: { id: string; onMove: (from: number, to: number) => void };
  /** What follows the rows, inside the list. */
  children?: ReactNode;
}

/** The column header and the rows of a page that is a list of songs. */
export function TrackList({ rows, onPlay, album = false, empty, find = '', highlight = null, editable, children }: TrackListProps) {
  const phone = isMobile.use();
  const query = find.trim().toLowerCase();
  const shown = useMemo(() => (query ? rows.filter((r) => words(r).includes(query)) : rows), [rows, query]);
  // A filtered list has no places to drag between.
  const filtered = shown !== rows;
  const drag = useReorder(filtered ? undefined : editable?.onMove);

  // The column header is see-through over the hero's colour band and turns
  // solid once it sticks under the top bar (Spotify does the same).
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const some = rows.length > 0;
  useEffect(() => {
    const el = sentinel.current;
    if (!el) { setStuck(false); return undefined; }
    const io = new IntersectionObserver(([e]) => setStuck(!e?.isIntersecting), { root: el.closest('.content'), rootMargin: '-6px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [some]);

  useEffect(() => {
    if (!highlight || !some) return;
    requestAnimationFrame(() => document.querySelector('.trackrow.hi')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }, [highlight, some]);

  return (
    <div className="tracklist">
      {some && <div ref={sentinel} style={{ height: 1 }} />}
      {some && (
        <div className={`trackhead ${album ? '' : 'with-art'} ${stuck ? 'stuck' : ''}`}>
          <span className="th-n">#</span>
          {!album && <span />}
          <span>{t('Title')}</span>
          <span>{album ? '' : t('Album')}</span>
          <span />
          <span className="th-dur"><Clock /></span>
          <span />
        </div>
      )}
      {!some && empty !== null && <p className="placeholder-note">{empty}</p>}
      {/* Rows still on their way: grey placeholders the page is laid out on, like Spotify's. */}
      {!some && empty === null && (
        <div className="skeleton-rows" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton-row">{!album && <i className="sk-art" />}<span><i className="sk-line w1" /><i className="sk-line w2" /></span></div>)}
        </div>
      )}
      {query && shown.length === 0 && (
        <p className="placeholder-note">{t('No matches for “{query}” in here.', { query: find })}</p>
      )}
      {some && (
        <VirtualList
          items={shown}
          rowHeight={phone ? 64 : 56}
          getKey={(row) => row.key}
          renderRow={(row, i) => (
            <div className={drag.mark(i)} {...drag.handlers(i)}>
              <TrackRow
                track={row.track} index={i + 1} onPlay={() => onPlay(row)}
                showArt={!album} showAlbum={!album} addedAt={row.addedAt}
                highlight={highlight === row.track.id}
                playlist={editable && row.itemId ? { id: editable.id, itemId: row.itemId } : undefined}
              />
            </div>
          )}
        />
      )}
      {children}
    </div>
  );
}
