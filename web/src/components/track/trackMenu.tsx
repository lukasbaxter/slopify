// A song's menu (Spotify's row menu, top to bottom; submenus open on hover).
// Shared by the track rows and the player bar's cover, so a right-click on
// either shows the same menu.
import type { Track } from '@slopify/contract';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { addToPlaylist, addToQueue, createPlaylistWith, hideTrack, removeFromPlaylist, share, toggleLike, useHidden } from '../../state/actions.ts';
import { flat, yourLibrary } from '../../state/library.ts';
import { useLiked } from '../../state/likes.ts';
import { intents, session } from '../../state/session.ts';
import { ContextMenu, type MenuEntry, type MenuHeader } from '../ui/ContextMenu.tsx';

// Menu glyphs, 16px, Spotify's outline weight.
// Shared with the entity-header sheets (artist / album / playlist ⋯), so every
// phone sheet row carries the same 16px glyphs.
export const I = {
  plus: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M15.25 8a.75.75 0 0 1-.75.75H8.75v5.75a.75.75 0 0 1-1.5 0V8.75H1.5a.75.75 0 0 1 0-1.5h5.75V1.5a.75.75 0 0 1 1.5 0v5.75h5.75a.75.75 0 0 1 .75.75z" /></svg>,
  queue: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M15 15H1v-1.5h14V15zm0-4.5H1V9h14v1.5zm-14-7A2.5 2.5 0 0 1 3.5 1h9a2.5 2.5 0 0 1 0 5h-9A2.5 2.5 0 0 1 1 3.5zm2.5-1a1 1 0 0 0 0 2h9a1 1 0 1 0 0-2h-9z" /></svg>,
  ban: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8z" /><path d="M4.97 4.97a.75.75 0 0 1 1.06 0L8 6.94l1.97-1.97a.75.75 0 1 1 1.06 1.06L9.06 8l1.97 1.97a.75.75 0 1 1-1.06 1.06L8 9.06l-1.97 1.97a.75.75 0 0 1-1.06-1.06L6.94 8 4.97 6.03a.75.75 0 0 1 0-1.06z" /></svg>,
  radio: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0z" /><path d="M3.05 3.05a7 7 0 0 0 0 9.9l1.06-1.06a5.5 5.5 0 0 1 0-7.78L3.05 3.05zm9.9 0-1.06 1.06a5.5 5.5 0 0 1 0 7.78l1.06 1.06a7 7 0 0 0 0-9.9z" /></svg>,
  artist: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M6.233.371a4.388 4.388 0 0 1 5.002 1.052c.421.459.713.992.904 1.554.143.421.263 1.173.22 1.894-.078 1.322-.638 2.408-1.399 3.316l-.127.152a.75.75 0 0 0 .201 1.13l2.209 1.275a4.75 4.75 0 0 1 2.375 4.114V16H0v-1.142a4.75 4.75 0 0 1 2.375-4.114l2.209-1.275a.75.75 0 0 0 .201-1.13l-.126-.152c-.761-.908-1.322-1.994-1.4-3.316-.043-.721.077-1.473.22-1.894a4.346 4.346 0 0 1 .904-1.554c.411-.448.91-.807 1.85-1.052zM8 1.5a2.9 2.9 0 0 0-2.8 2.087 5.53 5.53 0 0 0-.131 1.293c.055.934.44 1.717 1.062 2.459l.126.152a2.25 2.25 0 0 1-.603 3.39L3.445 12.156A3.25 3.25 0 0 0 1.5 14.5h13a3.25 3.25 0 0 0-1.945-2.344L10.346 10.88a2.25 2.25 0 0 1-.603-3.39l.127-.152c.62-.742 1.006-1.525 1.061-2.46a5.53 5.53 0 0 0-.13-1.292A2.9 2.9 0 0 0 8 1.5z" /></svg>,
  album: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM4.5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0z" /></svg>,
  down: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8z" /><path d="M7.25 4v5.19L5.03 6.97 3.97 8.03 8 12.06l4.03-4.03-1.06-1.06-2.22 2.22V4h-1.5z" /></svg>,
  trash: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M5.25 3v-.917C5.25.958 6.271 0 7.5 0h1c1.229 0 2.25.958 2.25 2.083V3h4.25v1.5h-1.028l-.86 10.28A1.5 1.5 0 0 1 11.617 16H4.383a1.5 1.5 0 0 1-1.495-1.22L2.028 4.5H1V3h4.25zm1.5-.917V3h2.5v-.917c0-.283-.278-.583-.75-.583h-1c-.472 0-.75.3-.75.583zM3.533 4.5l.848 10h7.238l.848-10H3.533z" /></svg>,
  heart: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1.69 2A4.582 4.582 0 0 1 8 2.023 4.583 4.583 0 0 1 11.88.817h.002a4.618 4.618 0 0 1 3.782 3.65v.003a4.543 4.543 0 0 1-1.011 3.84L9.35 14.629a1.765 1.765 0 0 1-2.093.464 1.762 1.762 0 0 1-.605-.463L1.348 8.309A4.582 4.582 0 0 1 1.689 2zm3.158.252A3.082 3.082 0 0 0 2.49 7.337l.005.005L7.8 13.664a.264.264 0 0 0 .311.069.262.262 0 0 0 .09-.069l5.312-6.33a3.043 3.043 0 0 0 .68-2.573 3.118 3.118 0 0 0-2.551-2.463 3.079 3.079 0 0 0-2.612.816l-.007.007a1.501 1.501 0 0 1-2.045 0l-.009-.008a3.082 3.082 0 0 0-2.121-.861z" /></svg>,
  heartOn: <svg viewBox="0 0 16 16" width="16" height="16" fill="var(--seek-accent, #1db954)"><path d="M15.724 4.22A4.313 4.313 0 0 0 12.192.814a4.269 4.269 0 0 0-3.622 1.13.837.837 0 0 1-1.14 0 4.272 4.272 0 0 0-6.21 5.855l5.916 7.05a1.128 1.128 0 0 0 1.727 0l5.916-7.05a4.228 4.228 0 0 0 .945-3.577z" /></svg>,
  lyrics: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" /><path d="M3.25 6.5a.75.75 0 0 1 .75.75 4 4 0 0 0 8 0 .75.75 0 0 1 1.5 0 5.5 5.5 0 0 1-4.75 5.45V14.5h-1.5v-1.8A5.5 5.5 0 0 1 2.5 7.25a.75.75 0 0 1 .75-.75z" /></svg>,
  share: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1 5.75A.75.75 0 0 1 1.75 5H4v1.5H2.5v8h11v-8H12V5h2.25a.75.75 0 0 1 .75.75v9.5a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75v-9.5z" /><path d="M8 9.013a.75.75 0 0 1-.75-.75V2.812L5.23 4.83a.75.75 0 1 1-1.06-1.06L8 .94l3.83 2.83a.75.75 0 1 1-1.06 1.06L8.75 2.812v5.451a.75.75 0 0 1-.75.75z" /></svg>,
  follow: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M6.233.371a4.388 4.388 0 0 1 5.002 1.052c.421.459.713.992.904 1.554.143.421.263 1.173.22 1.894-.078 1.322-.638 2.408-1.399 3.316l-.127.152a.75.75 0 0 0 .201 1.13l2.209 1.275a4.75 4.75 0 0 1 2.375 4.114V16H0v-1.142a4.75 4.75 0 0 1 2.375-4.114l2.209-1.275a.75.75 0 0 0 .201-1.13l-.126-.152c-.761-.908-1.322-1.994-1.4-3.316-.043-.721.077-1.473.22-1.894a4.346 4.346 0 0 1 .904-1.554c.411-.448.91-.807 1.85-1.052z" /></svg>,
  edit: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M11.838.714a2.438 2.438 0 0 1 3.448 3.448l-9.841 9.841c-.358.358-.79.633-1.267.804L.5 15.5l.693-3.678c.17-.477.446-.909.804-1.267L11.838.714zm2.387 1.06a.938.938 0 0 0-1.327 0l-9.84 9.84a1.6 1.6 0 0 0-.377.594l-.263 1.393 1.393-.263a1.6 1.6 0 0 0 .594-.377l9.84-9.84a.938.938 0 0 0 0-1.327z" /></svg>,
  gear: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4 8a4 4 0 1 1 8 0 4 4 0 0 1-8 0z" /><path d="M6.5 0h3l.4 2.1a6.1 6.1 0 0 1 1.3.75l2-.7 1.5 2.6-1.6 1.4a6.2 6.2 0 0 1 0 1.5l1.6 1.4-1.5 2.6-2-.7a6.1 6.1 0 0 1-1.3.75L9.5 16h-3l-.4-2.1a6.1 6.1 0 0 1-1.3-.75l-2 .7L1.3 11.25l1.6-1.4a6.2 6.2 0 0 1 0-1.5L1.3 6.95 2.8 4.35l2 .7a6.1 6.1 0 0 1 1.3-.75L6.5 0zm1.2 1.5-.3 1.7-.7.25a4.6 4.6 0 0 0-1.6.95l-.6.5-1.6-.6-.5.9 1.3 1.1-.1.75a4.7 4.7 0 0 0 0 1.4l.1.75-1.3 1.1.5.9 1.6-.6.6.5a4.6 4.6 0 0 0 1.6.95l.7.25.3 1.7h1l.3-1.7.7-.25a4.6 4.6 0 0 0 1.6-.95l.6-.5 1.6.6.5-.9-1.3-1.1.1-.75a4.7 4.7 0 0 0 0-1.4l-.1-.75 1.3-1.1-.5-.9-1.6.6-.6-.5a4.6 4.6 0 0 0-1.6-.95l-.7-.25-.3-1.7h-1z" /></svg>,
  sparkle: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 0c.3 2.9 1.1 4.6 2.2 5.8C11.4 6.9 13.1 7.7 16 8c-2.9.3-4.6 1.1-5.8 2.2C9.1 11.4 8.3 13.1 8 16c-.3-2.9-1.1-4.6-2.2-5.8C4.6 9.1 2.9 8.3 0 8c2.9-.3 4.6-1.1 5.8-2.2C6.9 4.6 7.7 2.9 8 0z" /></svg>,
  playlist: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M15 15H1v-1.5h14V15zm0-4.5H1V9h14v1.5zm-14-7A2.5 2.5 0 0 1 3.5 1h9a2.5 2.5 0 0 1 0 5h-9A2.5 2.5 0 0 1 1 3.5zm2.5-1a1 1 0 0 0 0 2h9a1 1 0 1 0 0-2h-9z" /></svg>,
  photo: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1 3.5A1.5 1.5 0 0 1 2.5 2h11A1.5 1.5 0 0 1 15 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5v-9zm1.5 0v6.3l2.6-2.6 3 3 2.1-2.1 3.3 3.3V3.5h-11zM5.5 5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z" /></svg>,
  play: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M3 1.713a.7.7 0 0 1 1.05-.607l10.89 6.288a.7.7 0 0 1 0 1.212L4.05 14.894A.7.7 0 0 1 3 14.288V1.713z" /></svg>,
  check: <svg viewBox="0 0 16 16" width="16" height="16" fill="#1ed760"><path d="M15.53 2.47a.75.75 0 0 1 0 1.06L6 13.06 .47 7.53a.75.75 0 0 1 1.06-1.06L6 10.94l8.47-8.47a.75.75 0 0 1 1.06 0z" /></svg>,
  pin: <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8.822.797a2.72 2.72 0 0 1 3.847 0l2.534 2.533a2.72 2.72 0 0 1 0 3.848l-3.678 3.678-1.337 4.988-4.486-4.486L1.28 15.78a.75.75 0 0 1-1.06-1.06l4.422-4.422L.156 5.812l4.987-1.337L8.822.797z" /></svg>,
};

export interface TrackMenuOptions {
  /** The row is in a playlist the listener can edit: offers "Remove from this playlist". */
  playlist?: { id: string; itemId: string };
  /** The row is a place in the queue: the queue's own, shorter menu. */
  entryId?: string;
}

const usePlaylists = () => yourLibrary.use((l) => l.items);
const byNames = (track: Track) => track.artists.map((a) => a.name).join(', ') || track.albumArtist.name;

export function useTrackMenu(track: Track | null | undefined, { playlist, entryId }: TrackMenuOptions = {}): MenuEntry[] {
  const liked = useLiked(track?.id);
  const excluded = useHidden(track?.id);
  const playlists = flat(usePlaylists(), 'playlist').map((p) => p.playlist);
  const playingEntry = session.use((s) => s?.current?.id);
  if (!track) return [];
  const like = { label: liked ? t('Remove from Liked Songs') : t('Add to Liked Songs'), onClick: () => void toggleLike(track) };
  const addTo = playlists.map((p) => ({ key: p.id, label: p.name, onClick: () => void addToPlaylist(p.id, [track]) }));
  const artists = track.artists;

  if (entryId) {
    return [
      entryId !== playingEntry ? { key: 'remove', label: t('Remove from queue'), onClick: () => void intents.queueRemove([entryId]) } : null,
      like,
      playlists.length ? { label: t('Add to playlist'), sub: addTo } : null,
      { sep: true },
      artists[0] ? { label: t('Go to artist'), onClick: () => navigate(to.artist(artists[0]!.id)) } : null,
      { label: t('Go to album'), onClick: () => navigate(to.album(track.album.id)) },
    ];
  }
  return [
    { label: t('Add to queue'), icon: I.queue, onClick: () => void addToQueue([track]) },
    { label: t('Add to playlist'), icon: I.plus, sub: [
      { label: t('New playlist'), icon: I.plus, onClick: () => void createPlaylistWith([track]) },
      playlists.length ? { sep: true } : null,
      ...addTo,
    ] },
    playlist ? { label: t('Remove from this playlist'), icon: I.trash, onClick: () => void removeFromPlaylist(playlist.id, playlist.itemId) } : null,
    { ...like, icon: liked ? I.heartOn : I.heart },
    { label: excluded ? t('Include in your taste profile') : t('Exclude from your taste profile'), icon: I.ban, onClick: () => void hideTrack(track, !excluded) },
    { sep: true },
    { label: t('Go to song radio'), icon: I.radio, onClick: () => navigate(to.radio('track', track.id)) },
    artists.length > 1
      ? { label: t('Go to artist'), icon: I.artist, sub: artists.map((a) => ({ key: a.id, label: a.name, onClick: () => navigate(to.artist(a.id)) })) }
      : artists[0] ? { label: t('Go to artist'), icon: I.artist, onClick: () => navigate(to.artist(artists[0]!.id)) } : null,
    { label: t('Go to album'), icon: I.album, onClick: () => navigate(to.album(track.album.id)) },
    { label: t('Share'), icon: I.share, onClick: () => void share({ path: `${to.album(track.album.id)}?track=${encodeURIComponent(track.id)}`, title: track.title, by: byNames(track) }) },
  ];
}

/** What a song's phone sheet says at its top: the cover, the title, who it is by. */
export const trackMenuHeader = (track: Track): MenuHeader => ({ image: artUrl(track.art, 160), title: track.title, sub: byNames(track) });

export interface MenuAt { x: number; y: number; fromButton?: boolean }

/** The open menu of one song. Mounted only while open, so a long list builds one menu, not one per row. */
export function TrackMenu({ track, at, onClose, ...options }: TrackMenuOptions & { track: Track; at: MenuAt; onClose: () => void }) {
  const items = useTrackMenu(track, options);
  return <ContextMenu x={at.x} y={at.y} anchorRight={!!at.fromButton} items={items} onClose={onClose} header={trackMenuHeader(track)} />;
}
