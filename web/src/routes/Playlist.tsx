import type { Track } from '@slopify/contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import { address, artUrl, call, routes } from '../api/client.ts';
import { ActionBar, queueEntry, useAddToPlaylist } from '../components/collection/ActionBar.tsx';
import { EditPlaylist } from '../components/collection/EditPlaylist.tsx';
import { ByOwner, EntityHero, HeroCover, LoadingPage, shortDuration, totalMs, useHero } from '../components/collection/EntityHero.tsx';
import { TrackList } from '../components/collection/TrackList.tsx';
import { type PlaySource, type Row, playRow, said, useLoad } from '../components/collection/useCollection.ts';
import { TrackRow } from '../components/track/TrackRow.tsx';
import { I } from '../components/track/trackMenu.tsx';
import type { MenuEntry } from '../components/ui/ContextMenu.tsx';
import { t } from '../lib/i18n.ts';
import { navigate, to, useLocation } from '../lib/router.ts';
import { addToPlaylist } from '../state/actions.ts';
import { deletePlaylist, flat, yourLibrary } from '../state/library.ts';
import { intents, mediaTicket, onChange } from '../state/session.ts';
import { isMobile, notify, warn } from '../state/ui.ts';

async function downloadZip(id: string, name: string) {
  try {
    // A download link cannot send the sign-in header: it carries a ticket.
    const ticket = await mediaTicket();
    const a = document.createElement('a');
    a.href = `${address(routes.playlistZip, { params: { id } })}?t=${encodeURIComponent(ticket)}`;
    a.download = `${name}.zip`;
    a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    notify(t('Preparing the zip: it downloads as the songs are converted'));
  } catch (e) { notify(said(e)); }
}

// Playlist page "Recommended": ten songs to add from the playlist's own
// circle of artists (the server ranks them, minus anything the playlist has
// or the listener has hidden). Refresh brings others.
function Recommended({ playlistId, hasSongs, hidden }: { playlistId: string; hasSongs: boolean; hidden: boolean }) {
  const [turn, setTurn] = useState(0);
  const [items, setItems] = useState<Track[] | null>(null);
  // Read when asking, not a reason to ask again: adding a song must not reshuffle the rest.
  const has = useRef(hasSongs);
  has.current = hasSongs;
  useEffect(() => {
    let alive = true;
    setItems(null);
    const asked: Promise<Track[]> = has.current
      ? call(routes.playlistRecommended, { params: { id: playlistId }, query: { limit: 10 } })
      // An empty playlist has no circle yet: what the listener plays most.
      : call(routes.home).then((h) => h.topTracks.map((x) => x.track));
    asked.then((out) => { if (alive) setItems(out.slice(0, 10)); }, () => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [playlistId, turn]);

  if (hidden || items?.length === 0) return null;
  const add = (track: Track) => {
    // Drop the row at once; the playlist itself reloads when the server says it changed.
    setItems((list) => list && list.filter((x) => x.id !== track.id));
    void addToPlaylist(playlistId, [track]);
  };
  const play = (list: Track[], track: Track) =>
    void intents.play({ source: { kind: 'tracks', ids: list.map((x) => x.id) }, startTrackId: track.id }).catch((e: unknown) => notify(said(e)));
  return (
    <section className="reco">
      <div className="reco-head">
        <div>
          <h2>{t('Recommended')}</h2>
          <p>{t('Based on what’s in this playlist')}</p>
        </div>
      </div>
      {items === null ? <p className="placeholder-note">{t('Finding songs…')}</p> : items.map((x) => (
        <div key={x.id} className="reco-row">
          <TrackRow track={x} showArt onPlay={() => play(items, x)} />
          <button className="reco-add" onClick={() => add(x)}>{t('Add')}</button>
        </div>
      ))}
      {items !== null && <button className="reco-refresh" onClick={() => setTurn((n) => n + 1)}>{t('Refresh')}</button>}
    </section>
  );
}

export function Playlist({ id }: { id: string }) {
  const phone = isMobile.use();
  // The rail already knows its name and picture: the header paints before the songs are in.
  const known = yourLibrary.use((l) => flat(l.items, 'playlist').find((p) => p.playlist.id === id)?.playlist);
  const { data, loading, error, reload, change } = useLoad(() => call(routes.playlist, { params: { id } }));
  useEffect(() => {
    const off = onChange('playlists', () => void reload());
    return () => { off(); };
  }, [reload]);
  const list = data ?? known;

  const [editing, setEditing] = useState(false);
  const [find, setFind] = useState('');
  // "Edit details" picked in the rail opens the page with the dialog up.
  const wantsEdit = !!useLocation().query.get('edit');
  useEffect(() => {
    if (!wantsEdit) return;
    setEditing(true);
    navigate(to.playlist(id), { replace: true });
  }, [wantsEdit, id]);

  const rows = useMemo<Row[]>(() => (data?.items ?? []).map((it, index) => ({ key: it.id, track: it.track, index, itemId: it.id, addedAt: it.addedAt })), [data]);
  const tracks = useMemo(() => rows.map((r) => r.track), [rows]);
  const source: PlaySource = { kind: 'playlist', id };
  const addTo = useAddToPlaylist(tracks, id);
  const hero = useHero(list?.art);

  if (loading && !list && !phone) return <LoadingPage />;
  const name = list?.name ?? '';

  // Shown in its new place first, then the server is told.
  const move = (from: number, toIndex: number) => {
    const item = data?.items[from];
    if (!item) return;
    change((p) => {
      const items = [...p.items];
      items.splice(toIndex, 0, ...items.splice(from, 1));
      return { ...p, items };
    });
    call(routes.movePlaylistItem, { params: { id, itemId: item.id }, body: { to: toIndex } }).catch((e: unknown) => {
      warn(t('Could not reorder: {error}', { error: said(e) }));
      void reload();
    });
  };
  const remove = async () => {
    if (!window.confirm(t('Delete "{name}"?', { name }))) return;
    // Its page has nothing left to show.
    if (await deletePlaylist(id, name)) navigate(to.home(), { replace: true });
  };
  const edit = () => setEditing(true);
  const menu: MenuEntry[] = [
    queueEntry(tracks),
    { label: t('Go to radio'), icon: I.radio, onClick: () => navigate(to.radio('playlist', id)) },
    addTo,
    tracks.length ? { label: t('Download as zip'), icon: I.down, onClick: () => void downloadZip(id, name) } : null,
    { sep: true },
    { label: t('Edit details'), icon: I.edit, onClick: edit },
    { label: t('Delete'), icon: I.trash, danger: true, onClick: () => void remove() },
  ];
  const total = totalMs(tracks);

  return (
    <div className="content" style={hero.style}>
      <EntityHero
        kind={t('Playlist')} title={name} tinted={hero.tinted} tracks={tracks} onEdit={edit}
        cover={<HeroCover art={list?.art} onEdit={edit} />}
        by={<ByOwner />}
        stats={[t('Playlist'), total ? shortDuration(total) : t('{n} songs', { n: tracks.length })].join(' • ')}
      />
      <ActionBar
        name={name} tracks={tracks} source={source} menu={menu}
        header={{ image: artUrl(list?.art, 160), title: name, sub: t('Playlist') }}
        find={{ value: find, set: setFind }}
      />
      {editing && list && <EditPlaylist playlist={list} onClose={() => setEditing(false)} onSaved={() => void reload()} />}
      <TrackList
        rows={rows} find={find} editable={{ id, onMove: move }}
        // A song can be in a playlist twice: play from the place, not just the song.
        onPlay={(row) => playRow(source, row, true)}
        empty={loading && !data ? null : error && !data ? t('Couldn’t load this — try again.') : t('This playlist is empty.')}
      >
        {data && <Recommended playlistId={id} hasSongs={data.items.length > 0} hidden={!!find.trim()} />}
      </TrackList>
    </div>
  );
}
