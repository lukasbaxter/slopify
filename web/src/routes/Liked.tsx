import type { Track } from '@slopify/contract';
import { useEffect, useMemo, useState } from 'react';
import { call, routes } from '../api/client.ts';
import { ActionBar, queueEntry, useAddToPlaylist } from '../components/collection/ActionBar.tsx';
import { ByOwner, EntityHero, useHero } from '../components/collection/EntityHero.tsx';
import { TrackList } from '../components/collection/TrackList.tsx';
import { type PlaySource, type Row, playRow, useLoad } from '../components/collection/useCollection.ts';
import { LikedCover } from '../components/shell/libraryIcons.tsx';
import { I } from '../components/track/trackMenu.tsx';
import { ContextMenu } from '../components/ui/ContextMenu.tsx';
import { N_, t } from '../lib/i18n.ts';
import { onChange } from '../state/session.ts';
import { isMobile } from '../state/ui.ts';

const PAGE = 500;
async function likedRows(): Promise<Row[]> {
  const rows: Row[] = [];
  for (;;) {
    const page = await call(routes.likedTracks, { query: { offset: rows.length, limit: PAGE } });
    for (const it of page.items) rows.push({ key: it.track.id, track: it.track, index: rows.length, addedAt: it.likedAt });
    if (!page.items.length || rows.length >= page.total) return rows;
  }
}

// Liked Songs sort on the phone ("Sort" chip).
const SORTS = [['recent', N_('Recently added')], ['title', N_('Title')], ['artist', N_('Artist')], ['album', N_('Album')]] as const;
type Sort = (typeof SORTS)[number][0];
const sortKey = (sort: Sort, x: Track) => (sort === 'title' ? x.title : sort === 'artist' ? x.artists[0]?.name || x.albumArtist.name : x.album.title) || '';

const SOURCE: PlaySource = { kind: 'liked' };

export function Liked() {
  const phone = isMobile.use();
  const { data, loading, error, reload } = useLoad(likedRows);
  useEffect(() => {
    const off = onChange('likes', () => void reload());
    return () => { off(); };
  }, [reload]);

  const [find, setFind] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const rows = useMemo(() => {
    const all = data ?? [];
    if (!phone || sort === 'recent') return all;
    return [...all].sort((a, b) => sortKey(sort, a.track).localeCompare(sortKey(sort, b.track), undefined, { sensitivity: 'base' }));
  }, [data, phone, sort]);
  const tracks = useMemo(() => (data ?? []).map((r) => r.track), [data]);
  const addTo = useAddToPlaylist(tracks);
  const hero = useHero(null, '#5038a0');
  const name = t('Liked Songs');

  return (
    <div className={`content ${phone ? 'liked-page' : ''}`} style={hero.style}>
      {/* Spotify's Liked Songs: "Find in Liked Songs" + Sort chip pinned at the very top, above the cover. */}
      {phone && (
        <div className="liked-find">
          <label className="liked-find-field">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M7 1.75a5.25 5.25 0 1 0 0 10.5 5.25 5.25 0 0 0 0-10.5zM.25 7a6.75 6.75 0 1 1 12.096 4.12l3.184 3.185a.75.75 0 1 1-1.06 1.06L11.284 12.18A6.75 6.75 0 0 1 .25 7z" /></svg>
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('Find in Liked Songs')} spellCheck="false" />
            {find && <button type="button" onClick={() => setFind('')} aria-label={t('Clear')}>×</button>}
          </label>
          <button className="pill sortchip" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setSortMenu({ x: r.left, y: r.bottom }); }}>{t('Sort')}</button>
          {sortMenu && (
            <ContextMenu
              x={sortMenu.x} y={sortMenu.y} onClose={() => setSortMenu(null)}
              header={{ icon: I.playlist, title: t('Sort by'), sub: t(SORTS.find(([k]) => k === sort)![1]) }}
              items={SORTS.map(([k, label]) => ({ key: k, label: t(label), icon: k === sort ? I.check : null, onClick: () => setSort(k) }))}
            />
          )}
        </div>
      )}
      <EntityHero
        kind={t('Playlist')} title={name} tinted tracks={tracks}
        cover={<LikedCover />}
        by={<ByOwner />}
        stats={tracks.length === 1 ? t('Playlist • 1 song') : t('Playlist • {n} songs', { n: tracks.length })}
      />
      <ActionBar
        name={name} tracks={tracks} source={SOURCE} menu={[queueEntry(tracks), addTo]}
        header={{ icon: <LikedCover className="ctxmenu-head-liked" heart={45} />, title: name, sub: t('Playlist') }}
        find={{ value: find, set: setFind }}
      />
      <TrackList
        rows={rows} find={find}
        onPlay={(row) => playRow(SOURCE, row)}
        empty={loading && !data ? null : error && !data ? t('Couldn’t load this — try again.') : t('Songs you like will appear here. Save songs by tapping the heart icon.')}
      />
    </div>
  );
}
