import { useMemo, useState } from 'react';
import { artUrl, call, routes } from '../api/client.ts';
import { ActionBar, queueEntry, useAddToPlaylist } from '../components/collection/ActionBar.tsx';
import { ByArtist, EntityHero, HeroCover, LoadingPage, totalMs, useHero } from '../components/collection/EntityHero.tsx';
import { TrackList } from '../components/collection/TrackList.tsx';
import { type PlaySource, type Row, playRow, said, useLoad } from '../components/collection/useCollection.ts';
import { I } from '../components/track/trackMenu.tsx';
import type { MenuEntry } from '../components/ui/ContextMenu.tsx';
import { N_, t } from '../lib/i18n.ts';
import { navigate, to, useLocation } from '../lib/router.ts';
import { share } from '../state/actions.ts';
import { flat, loadYourLibrary, removeSavedAlbum, yourLibrary } from '../state/library.ts';
import { isMobile, notify, warn } from '../state/ui.ts';

// Spotify's rule of thumb for a release with no declared type: up to three
// tracks (under 30 min) is a single, up to six an EP, otherwise an album.
export function releaseType(album: { title: string; artist: { name: string }; trackCount: number; durationMs: number }): string {
  const n = album.trackCount;
  const mins = album.durationMs / 60_000;
  if (/various artists/i.test(album.artist.name)) return N_('Compilation');
  if (/\b(EP)\b\s*$|\s[-–]\s*EP\s*$/i.test(album.title)) return N_('EP');
  if (/\s[-–]\s*Single\s*$|\(single\)$/i.test(album.title)) return N_('Single');
  if (n && n <= 3 && (!mins || mins < 30)) return N_('Single');
  if (n && n <= 6 && (!mins || mins < 30)) return N_('EP');
  return N_('Album');
}

/** "Save to Your Library" for an album: shown at once, then sent. */
function useSaved(id: string) {
  const inLibrary = yourLibrary.use((l) => flat(l.items, 'album').some((a) => a.album.id === id));
  const [ahead, setAhead] = useState<boolean | null>(null);
  const on = ahead ?? inLibrary;
  const toggle = async () => {
    setAhead(!on);
    try {
      if (on) await removeSavedAlbum(id);
      else {
        await call(routes.saveAlbum, { params: { id }, body: {} });
        notify(t('Added to Your Library'));
        await loadYourLibrary();
      }
    } catch (e) { warn(`Could not update: ${said(e)}`); }
    setAhead(null);
  };
  return { on, toggle: () => void toggle() };
}

export function Album({ id }: { id: string }) {
  const phone = isMobile.use();
  const { data: album, loading, error } = useLoad(() => call(routes.album, { params: { id } }));
  // A shared link to a song opens its album with the song's row lit.
  const highlight = useLocation().query.get('track');
  const [find, setFind] = useState('');
  const saved = useSaved(id);
  const hero = useHero(album?.art);

  const tracks = album?.tracks ?? [];
  const rows = useMemo<Row[]>(() => (album?.tracks ?? []).map((track, index) => ({ key: `${track.id}-${index}`, track, index })), [album]);
  const source: PlaySource = { kind: 'album', id };
  const addTo = useAddToPlaylist(tracks);

  if (loading && !album && !phone) return <LoadingPage />;

  const kind = album ? t(releaseType({ ...album, trackCount: album.trackCount || tracks.length, durationMs: album.durationMs || totalMs(tracks) })) : t('Album');
  const menu: MenuEntry[] = album ? [
    queueEntry(tracks),
    { label: t('Go to radio'), icon: I.radio, onClick: () => navigate(to.radio('album', id)) },
    addTo,
    { label: t('Go to artist'), icon: I.artist, onClick: () => navigate(to.artist(album.artist.id)) },
    { label: saved.on ? t('Remove from Your Library') : t('Save to Your Library'), icon: saved.on ? I.heartOn : I.heart, onClick: saved.toggle },
    { label: t('Share'), icon: I.share, onClick: () => void share({ path: to.album(id), title: album.title, by: album.artist.name }) },
  ] : [];

  return (
    <div className="content" style={hero.style}>
      <EntityHero
        kind={kind} title={album?.title ?? ''} tinted={hero.tinted} tracks={tracks}
        cover={<HeroCover art={album?.art} />}
        by={album && <ByArtist artist={album.artist} year={album.year} />}
        stats={[kind, album?.year].filter(Boolean).join(' • ')}
      />
      <ActionBar
        name={album?.title ?? ''} tracks={tracks} source={source} menu={menu} save={saved}
        header={{ image: artUrl(album?.art, 160), title: album?.title ?? '', sub: album?.artist.name || t('Album') }}
        find={{ value: find, set: setFind, album: true }}
      />
      <TrackList
        album rows={rows} find={find} highlight={highlight}
        onPlay={(row) => playRow(source, row)}
        empty={loading ? null : error && !album ? t('Couldn’t load this — try again.') : t('This album is empty.')}
      />
    </div>
  );
}
