// Your Library: playlists, saved albums and followed artists, in the
// listener's own order and folders. Read once, and again whenever any
// device of the account changes it.
import type { LibraryEntry } from '@slopify/contract';
import { call, routes } from '../api/client.ts';
import { N_, t } from '../lib/i18n.ts';
import { inFolder, toPlaced, without } from '../lib/libraryTree.ts';
import { createStore } from '../lib/store.ts';
import { onChange } from './session.ts';
import { notify, warn } from './ui.ts';

export type { LibraryEntry };
export const yourLibrary = createStore<{ items: LibraryEntry[]; loaded: boolean }>({ items: [], loaded: false });

// A change made here shows at once and is newer than any answer asked for before it.
let changes = 0, sending = 0;

export async function loadYourLibrary() {
  const at = changes;
  const r = await call(routes.yourLibrary);
  if (!sending && at === changes) yourLibrary.set({ items: r.items, loaded: true });
}
for (const topic of ['playlists', 'library', 'likes', 'your-library']) onChange(topic, () => void loadYourLibrary().catch(() => {}));

/** Every entry of one kind, folders opened up. */
export function flat<K extends 'playlist' | 'album' | 'artist'>(items: LibraryEntry[], kind: K): Extract<LibraryEntry, { kind: K }>[] {
  return items.flatMap((e) => (e.kind === 'folder' ? flat(e.items, kind) : e.kind === kind ? [e as Extract<LibraryEntry, { kind: K }>] : []));
}
export const usePlaylists = () => yourLibrary.use((l) => l.items);

const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The library as it will be is shown at once and the change goes up after;
// then it is read again as the server has it. When the server says no, what
// was there before comes back, with a word about it. Answers whether it went.
async function change(next: LibraryEntry[], send: () => Promise<unknown>, failed = N_('Could not save Your Library: {error}')): Promise<boolean> {
  const before = yourLibrary.get();
  const mine = ++changes;
  yourLibrary.set({ items: next, loaded: true });
  sending++;
  const went = await send().then(() => true, (e: unknown) => {
    if (mine === changes) yourLibrary.set(before);
    warn(t(failed, { error: errorOf(e) }));
    return false;
  });
  sending--;
  if (went && mine === changes) await loadYourLibrary().catch(() => {});
  return went;
}
const now = () => yourLibrary.get().items;

// --- the arrangement and its folders ----------------------------------------

/** The whole arrangement, as it is after a drag. */
export const arrange = (items: LibraryEntry[]) => change(items, () => call(routes.arrangeYourLibrary, { body: { items: toPlaced(items) } }));

export const createFolder = (name: string) =>
  change([{ kind: 'folder', folder: { id: `new-${Date.now().toString(36)}`, name, art: null }, items: [] }, ...now()], () => call(routes.createLibraryFolder, { body: { name } }));

export const renameFolder = (id: string, name: string) =>
  change(inFolder(now(), id, (f) => [{ ...f, folder: { ...f.folder, name } }]), () => call(routes.renameLibraryFolder, { params: { id }, body: { name } }));

/** A picture of its own, like a playlist's. */
export const setFolderCover = (id: string, picture: Blob) => {
  const args = { params: { id }, body: picture };
  return change(now(), () => call(routes.setLibraryFolderCover, args));
};

/** What it held goes back where the folder was; none of it is deleted. */
export const deleteFolder = (id: string) =>
  change(inFolder(now(), id, (f) => f.items), () => call(routes.deleteLibraryFolder, { params: { id } }));

// --- what is in it ----------------------------------------------------------

export async function createPlaylist(name: string) {
  try {
    await call(routes.createPlaylist, { body: { name } });
    await loadYourLibrary();
    notify(t('Created {name}', { name }));
  } catch (e) { warn(t('Could not create playlist: {error}', { error: errorOf(e) })); }
}

export async function deletePlaylist(id: string, name: string): Promise<boolean> {
  const went = await change(without(now(), id), () => call(routes.deletePlaylist, { params: { id } }), N_('Could not delete: {error}'));
  if (went) notify(t('Deleted {name}', { name }));
  return went;
}

export async function removeSavedAlbum(id: string) {
  if (await change(without(now(), id), () => call(routes.unsaveAlbum, { params: { id } }), N_('Could not update: {error}'))) notify(t('Removed from Your Library'));
}

export const unfollowArtist = (id: string) => change(without(now(), id), () => call(routes.unfollowArtist, { params: { id } }), N_('Could not update: {error}'));

// --- liked songs ------------------------------------------------------------

/** How many songs are liked; null until it is known. */
export const likedCount = createStore<number | null>(null);
export async function loadLikedCount() {
  likedCount.set((await call(routes.likedTracks, { query: { limit: 1 } })).total);
}
onChange('likes', () => void loadLikedCount().catch(() => {}));
