// The menus of the full-screen player: the playing song's ⋯ sheet on the
// phone, and the visualizer's settings.
import type { Track } from '@slopify/contract';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { to } from '../../lib/router.ts';
import { addToPlaylist, addToQueue, createPlaylistWith, share, toggleLike } from '../../state/actions.ts';
import { flat, yourLibrary } from '../../state/library.ts';
import { useLiked } from '../../state/likes.ts';
import { type SessionState, intents, serverNow, session } from '../../state/session.ts';
import { I } from '../track/trackMenu.tsx';
import type { MenuEntry, MenuHeader, MenuItem } from '../ui/ContextMenu.tsx';
import { EQ_STYLES, GRADIENTS, GRADIENT_NAMES, type VizSettings } from './Visualizer.tsx';

const Moon = <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M14 9.8A6 6 0 0 1 6.2 2 6 6 0 1 0 14 9.8z" /></svg>;
const Share = <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1.5 5 4.5l1.06 1.06L7.25 4.37V10h1.5V4.37l1.19 1.19L11 4.5 8 1.5z" /><path d="M3 7h3v1.5H4.5v5h7v-5H10V7h3v8H3V7z" /></svg>;
export const VizGlyph = ({ size = 24 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 12h1.5M6.5 8v8M10 4.5v15M13.5 8v8M17 6v12M20.5 10v4" /></svg>
);

// Spotify's sleep timer: stop the music after a while, or when this song
// ends. The server keeps it, so it is the same on every device and runs out
// even with this phone locked or closed.
const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60];
const ask = (wish: Promise<unknown>) => void wish.catch(() => {});
function sleepItem(z: SessionState['sleep']): MenuItem {
  const at = z && 'at' in z ? z.at : null;
  const left = at ? Math.max(1, Math.ceil((at - serverNow()) / 60000)) : 0;
  const h = Math.floor(left / 60), m = left % 60;
  const label = z && !at ? t('Sleep timer: end of track') : at
    ? (left >= 60 ? (m ? t('Sleep timer: {h} h {m} min left', { h, m }) : t('Sleep timer: {h} h left', { h })) : t('Sleep timer: {m} min left', { m: left }))
    : t('Sleep timer');
  return {
    label, icon: Moon, sub: [
      ...SLEEP_MINUTES.map((n) => ({ key: `m${n}`, label: n === 60 ? t('1 hour') : t('{n} minutes', { n }), onClick: () => ask(intents.sleep({ at: serverNow() + n * 60000 })) })),
      { key: 'eot', label: t('End of track'), onClick: () => ask(intents.sleep({ afterCurrent: true })) },
      z ? { sep: true } : null,
      z ? { key: 'off', label: t('Turn off timer'), onClick: () => ask(intents.sleep(null)) } : null,
    ],
  };
}

const byNames = (track: Track) => track.artists.map((a) => a.name).join(', ') || track.albumArtist.name;

/**
 * The playing song's menu as the phone's bottom sheet: playlist, queue, like,
 * artist, album, radio, share, sleep timer. `leave` goes to a page and closes
 * the player; `close` only closes it.
 */
export function useNowPlayingMenu(track: Track | null, leave: (path: string) => void, close: () => void): { items: MenuEntry[]; header: MenuHeader | null } {
  const liked = useLiked(track?.id);
  const playlists = flat(yourLibrary.use((l) => l.items), 'playlist').map((p) => p.playlist);
  const sleep = session.use((s) => s?.sleep ?? null);
  if (!track) return { items: [], header: null };
  const artists = track.artists.filter((a) => a.id);
  const items: MenuEntry[] = [
    { label: t('Add to queue'), icon: I.queue, onClick: () => void addToQueue([track]) },
    { label: t('Add to playlist'), icon: I.plus, sub: [
      { label: t('New playlist'), icon: I.plus, onClick: () => { close(); void createPlaylistWith([track]); } },
      playlists.length ? { sep: true } : null,
      ...playlists.map((p) => ({ key: p.id, label: p.name, onClick: () => void addToPlaylist(p.id, [track]) })),
    ] },
    { label: liked ? t('Remove from Liked Songs') : t('Add to Liked Songs'), icon: liked ? I.heartOn : I.heart, onClick: () => void toggleLike(track) },
    { sep: true },
    { label: t('Go to song radio'), icon: I.radio, onClick: () => leave(to.radio('track', track.id)) },
    artists.length > 1
      ? { label: t('Go to artist'), icon: I.artist, sub: artists.map((a) => ({ key: a.id, label: a.name, onClick: () => leave(to.artist(a.id)) })) }
      : artists[0] ? { label: t('Go to artist'), icon: I.artist, onClick: () => leave(to.artist(artists[0]!.id)) } : null,
    { label: t('Go to album'), icon: I.album, onClick: () => leave(to.album(track.album.id)) },
    { sep: true },
    { label: t('Share'), icon: Share, onClick: () => void share({ path: `${to.album(track.album.id)}?track=${encodeURIComponent(track.id)}`, title: track.title, by: byNames(track) }) },
    sleepItem(sleep),
  ];
  return { items, header: { image: artUrl(track.art, 160), title: track.title, sub: byNames(track) } };
}

/** Visualizer settings (style, colours, smoothing) behind the tab's ⋯ menu. */
export function vizMenu(viz: VizSettings, set: (patch: Partial<VizSettings>) => void, phone: boolean): MenuEntry[] {
  // Phone sheets get a right-aligned check glyph; the desktop menu keeps its text tick.
  const tick = (on: boolean) => (!phone && on ? '  ✓' : '');
  return [
    { label: t('Style'), sub: EQ_STYLES.map((s) => ({ key: s.id, label: `${t(s.name)}${tick(viz.style === s.id)}`, checked: phone && viz.style === s.id, onClick: () => set({ style: s.id }) })) },
    { label: t('Colours'), sub: GRADIENTS.map((g) => ({ key: g, label: `${g === 'album' ? t('Match album art') : t(GRADIENT_NAMES[g] || g)}${tick(viz.gradient === g)}`, checked: phone && viz.gradient === g, onClick: () => set({ gradient: g }) })) },
    { sep: true },
    // 0 = raw every frame (real time); 0.95 = very calm.
    { slider: true, key: 'smoothing', label: t('Smoothing'), min: 0, max: 0.95, step: 0.05, value: viz.smoothing, format: (v) => (v === 0 ? t('Real time') : `${Math.round(v * 100)}%`), onChange: (v) => set({ smoothing: v }) },
  ];
}
