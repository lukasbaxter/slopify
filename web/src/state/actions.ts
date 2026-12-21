// What can be done with a song from anywhere it is shown: like it, queue it,
// add it to a playlist, hide it, share it. Each does the thing on the server
// and says how it went in a toast.
import type { Track } from '@slopify/contract';
import { useEffect } from 'react';
import { call, routes } from '../api/client.ts';
import { askDuplicate, askPlaylistName } from '../components/ui/Dialogs.tsx';
import { t } from '../lib/i18n.ts';
import { createStore } from '../lib/store.ts';
import { me } from './auth.ts';
import { flat, yourLibrary } from './library.ts';
import { liked, setLiked } from './likes.ts';
import { intents, onChange } from './session.ts';
import { notify } from './ui.ts';

type Song = Pick<Track, 'id' | 'title'>;
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

// --- liked ------------------------------------------------------------------

export async function toggleLike(track: Pick<Track, 'id'>) {
  const on = !liked.get().has(track.id);
  try {
    await setLiked(track.id, on);
  } catch (e) {
    notify(t('Not saved: {error}', { error: said(e).slice(0, 60) }));
    return;
  }
  notify(on ? t('Added to Liked Songs') : t('Removed from Liked Songs'));
}

// --- the queue --------------------------------------------------------------

const queue = (where: 'next' | 'end') => async (tracks: readonly Pick<Track, 'id'>[]) => {
  if (!tracks.length) return;
  try {
    await intents.queueAdd(tracks.map((x) => x.id), where);
  } catch (e) {
    notify(t('Could not add: {error}', { error: said(e) }));
  }
};
/** Right after what is playing, behind anything already put there. */
export const playNext = queue('next');
/** "Add to queue": the same place, so a queued song comes before the rest of the album or playlist. */
export const addToQueue = queue('next');

// --- playlists --------------------------------------------------------------

/** true for a song the playlist has, or one that came earlier in the batch. */
export function markDuplicates(ids: readonly string[], existing: Iterable<string>): boolean[] {
  const seen = new Set(existing);
  return ids.map((id) => { const dup = seen.has(id); seen.add(id); return dup; });
}

export function addedToast(name: string, added: number, skipped: number): string {
  if (!skipped) return t('Added to {name}', { name });
  if (!added) return t('Already in {name}', { name });
  return t('Added {added} to {name}, skipped {skipped} already there', { added, name, skipped });
}

const playlistName = (id: string) => flat(yourLibrary.get().items, 'playlist').find((p) => p.playlist.id === id)?.playlist.name ?? '';

/**
 * "Add to playlist", the one way every menu does it: one song (a row, the
 * queue, now playing) or many (a page menu). Ask the server which songs the
 * playlist has, ask about each of those again (or about all of them at
 * once), then one request with what is kept. Resolves how many were added.
 */
export async function addToPlaylist(playlistId: string, tracks: readonly Song[]): Promise<number> {
  const ids = tracks.map((x) => x.id);
  if (!ids.length) return 0;
  const name = playlistName(playlistId);
  try {
    const has = await call(routes.playlistContains, { params: { id: playlistId }, body: { trackIds: [...new Set(ids)] } });
    const dups = markDuplicates(ids, has.ids);
    let left = dups.filter(Boolean).length;
    let forAll: boolean | null = null;
    const keep: string[] = [];
    for (const [i, id] of ids.entries()) {
      if (!dups[i]) { keep.push(id); continue; }
      let add: boolean | null = forAll;
      if (add === null) {
        const a = await askDuplicate({ song: tracks[i]?.title ?? '', playlist: name, left });
        add = a.add;
        if (a.all) forAll = add;
      }
      if (add) keep.push(id);
      left--;
    }
    if (keep.length) await call(routes.addPlaylistItems, { params: { id: playlistId }, body: { trackIds: keep } });
    notify(addedToast(name, keep.length, ids.length - keep.length));
    return keep.length;
  } catch (e) {
    notify(t('Could not add: {error}', { error: said(e) }));
    return 0;
  }
}

/** Asks for a name, then makes the playlist with these songs in it. Resolves its id, or null when nothing was made. */
export async function createPlaylistWith(tracks: readonly (Song & { album?: { title: string } })[]): Promise<string | null> {
  const name = await askPlaylistName(tracks[0]?.album?.title || t('My Playlist'));
  if (!name) return null;
  try {
    const made = await call(routes.createPlaylist, { body: { name, trackIds: tracks.map((x) => x.id) } });
    notify(tracks.length ? t('Added to {name}', { name }) : t('Created {name}', { name }));
    return made.id;
  } catch (e) {
    notify(t('Could not create playlist: {error}', { error: said(e) }));
    return null;
  }
}

/** Takes one place out of a playlist. Resolves whether it went. */
export async function removeFromPlaylist(playlistId: string, itemId: string): Promise<boolean> {
  try {
    await call(routes.removePlaylistItem, { params: { id: playlistId, itemId } });
    notify(t('Removed from playlist'));
    return true;
  } catch (e) {
    notify(t('Could not remove: {error}', { error: said(e) }));
    return false;
  }
}

// --- hidden songs -----------------------------------------------------------
// "Exclude from your taste profile": radio, mixes and smart shuffle skip it.

export const hidden = createStore<ReadonlySet<string>>(new Set());
let hiddenAsked = false;

export async function loadHidden() {
  hiddenAsked = true;
  try {
    hidden.set(new Set(Object.keys(await call(routes.hiddenTrackIds))));
  } catch (e) {
    hiddenAsked = false;
    throw e;
  }
}
onChange('hidden', () => void loadHidden().catch(() => {}));
// Another account's list is not this one's.
me.subscribe(() => { if (!me.get()) { hiddenAsked = false; hidden.set(new Set()); } });

/** Whether a song is hidden. The list is read the first time anything asks. */
export function useHidden(trackId: string | undefined): boolean {
  useEffect(() => { if (!hiddenAsked) void loadHidden().catch(() => {}); }, []);
  return hidden.use((s) => !!trackId && s.has(trackId));
}

export async function hideTrack(track: Pick<Track, 'id'>, on = true) {
  const before = hidden.get();
  const next = new Set(before);
  if (on) next.add(track.id); else next.delete(track.id);
  hidden.set(next);
  try {
    await call(on ? routes.hideTrack : routes.unhideTrack, { params: { id: track.id } });
    notify(on ? t('Excluded from your taste profile') : t('Included in your taste profile'));
  } catch (e) {
    hidden.set(before);
    notify(`Could not update: ${said(e)}`);
  }
}

// --- sharing ----------------------------------------------------------------

/**
 * Share a song, album or artist: a link that opens it in Slopify for anyone
 * with an account here. Touch screens get the system share sheet, desktops a
 * copied link and a toast. Playlists are not shareable: they would need
 * permissions.
 */
export async function share({ path, title, by }: { path: string; title: string; by?: string }) {
  const url = new URL(path, window.location.origin).toString();
  try {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    if (coarse && typeof navigator.share === 'function') { await navigator.share({ title: by ? `${title} — ${by}` : title, url }); return; }
    await navigator.clipboard.writeText(url);
    notify(t('Link copied'));
  } catch (e) {
    if ((e as Error | null)?.name !== 'AbortError') notify(t('Could not copy the link')); // AbortError: the share sheet was dismissed
  }
}
