// "Your Library": a person's playlists, saved albums and followed artists
// in the order and folders they arranged.
import type { Db } from '../core/db.ts';
import { badRequest, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import type { Artwork } from '../library/artwork.ts';
import type { Likes } from './likes.ts';
import type { Playlists } from './playlists.ts';

type Kind = 'playlist' | 'album' | 'artist';
export interface Ref { kind: Kind; id: string }
export type Arrangement = (Ref | { kind: 'folder'; id: string; items: Ref[] })[];

const MAX = 20_000;
const key = (kind: string, id: string) => `${kind}:${id}`;

export class YourLibrary {
  private readonly db: Db;
  private readonly playlists: Playlists;
  private readonly likes: Likes;
  private readonly artwork: Artwork;
  private readonly now: () => number;

  constructor(db: Db, playlists: Playlists, likes: Likes, artwork: Artwork, now: () => number) {
    this.db = db;
    this.playlists = playlists;
    this.likes = likes;
    this.artwork = artwork;
    this.now = now;
  }

  /** Everything the account has saved, by "kind:id", with the time it was saved. */
  private saved(userId: string) {
    const playlists = this.playlists.list(userId).map((playlist) => ({ at: playlist.createdAt, entry: { kind: 'playlist' as const, playlist } }));
    const albums = this.likes.albums(userId).map((a) => ({ at: a.savedAt, entry: { kind: 'album' as const, album: a.album, savedAt: a.savedAt } }));
    const artists = this.likes.artists(userId).map((a) => ({ at: a.followedAt, entry: { kind: 'artist' as const, artist: a.artist, followedAt: a.followedAt } }));
    const idOf = (e: (typeof playlists | typeof albums | typeof artists)[number]['entry']) =>
      e.kind === 'playlist' ? e.playlist.id : e.kind === 'album' ? e.album.id : e.artist.id;
    return new Map([...playlists, ...albums, ...artists].map((s) => [key(s.entry.kind, idOf(s.entry)), s]));
  }

  private folders(userId: string) {
    return this.db.all<{ id: string; name: string; art: string | null; created_at: number }>(
      'SELECT id, name, art, created_at FROM library_folders WHERE user_id = ? ORDER BY created_at DESC, id', userId);
  }

  get(userId: string) {
    const saved = this.saved(userId);
    const folders = new Map(this.folders(userId).map((f) => [f.id, { at: f.created_at, folder: { id: f.id, name: f.name, art: f.art }, items: [] as SavedEntry[] }]));
    type SavedEntry = NonNullable<ReturnType<typeof saved.get>>['entry'];
    type Entry = SavedEntry | { kind: 'folder'; folder: { id: string; name: string; art: string | null }; items: SavedEntry[] };
    const placed: Entry[] = [];
    const seen = new Set<string>();
    const places = this.db.all<{ kind: string; item_id: string; folder_id: string | null }>(
      'SELECT kind, item_id, folder_id FROM library_places WHERE user_id = ? ORDER BY position, item_id', userId);
    for (const p of places) {
      const k = key(p.kind, p.item_id);
      if (p.kind === 'folder') {
        const f = folders.get(p.item_id);
        if (f) placed.push({ kind: 'folder', folder: f.folder, items: f.items });
      } else {
        const s = saved.get(k);
        if (!s) continue; // no longer saved
        const inside = p.folder_id ? folders.get(p.folder_id) : undefined;
        if (inside) inside.items.push(s.entry);
        else placed.push(s.entry);
      }
      seen.add(k);
    }
    // No place yet: at the top, newest first.
    const fresh: { at: number; entry: Entry }[] = [];
    for (const [k, s] of saved) if (!seen.has(k)) fresh.push(s);
    for (const [id, f] of folders) if (!seen.has(key('folder', id))) fresh.push({ at: f.at, entry: { kind: 'folder', folder: f.folder, items: f.items } });
    fresh.sort((a, b) => b.at - a.at);
    return { items: [...fresh.map((f) => f.entry), ...placed] };
  }

  /** Stores the arrangement, putting right what does not fit. */
  arrange(userId: string, items: Arrangement) {
    if (items.reduce((n, i) => n + 1 + (i.kind === 'folder' ? i.items.length : 0), 0) > MAX) {
      throw badRequest(`Your Library holds at most ${MAX} things`);
    }
    const saved = this.saved(userId);
    const mine = new Set(this.folders(userId).map((f) => f.id));
    const before = new Map<string, Ref[]>();
    for (const p of this.db.all<{ kind: Kind; item_id: string; folder_id: string }>(
      "SELECT kind, item_id, folder_id FROM library_places WHERE user_id = ? AND folder_id IS NOT NULL ORDER BY position", userId)) {
      before.set(p.folder_id, [...(before.get(p.folder_id) ?? []), { kind: p.kind, id: p.item_id }]);
    }

    const seen = new Set<string>();
    // Named twice: the first place counts. Not saved (any more): left out.
    const take = (ref: { kind: string; id: string }) => {
      const k = key(ref.kind, ref.id);
      if (seen.has(k) || (ref.kind !== 'folder' && !saved.has(k))) return false;
      seen.add(k);
      return true;
    };
    const top: { kind: string; id: string }[] = [];
    const inside = new Map<string, Ref[]>();
    for (const item of items) {
      if (item.kind !== 'folder') {
        if (take(item)) top.push(item);
      } else if (mine.has(item.id)) {
        if (take(item)) {
          top.push({ kind: 'folder', id: item.id });
          inside.set(item.id, item.items.filter(take));
        }
      } else {
        // A folder another device deleted meanwhile: what it held goes where it was.
        for (const ref of item.items) if (take(ref)) top.push(ref);
      }
    }
    // A folder the arrangement left out keeps what it held, and goes first.
    for (const id of mine) {
      if (seen.has(key('folder', id))) continue;
      seen.add(key('folder', id));
      top.unshift({ kind: 'folder', id });
      inside.set(id, (before.get(id) ?? []).filter(take));
    }

    this.db.transaction(() => {
      this.db.run('DELETE FROM library_places WHERE user_id = ?', userId);
      const insert = (ref: { kind: string; id: string }, folder: string | null, position: number) =>
        this.db.run('INSERT INTO library_places (user_id, kind, item_id, folder_id, position) VALUES (?, ?, ?, ?, ?)', userId, ref.kind, ref.id, folder, position);
      top.forEach((ref, i) => insert(ref, null, i));
      for (const [folder, refs] of inside) refs.forEach((ref, i) => insert(ref, folder, i));
    });
    return this.get(userId);
  }

  /** The arrangement as it is now, in the shape `arrange` takes. */
  private current(userId: string): Arrangement {
    const ref = (e: { kind: Kind } & Record<string, unknown>): Ref => ({ kind: e.kind, id: (e[e.kind] as { id: string }).id });
    return this.get(userId).items.map((e) =>
      e.kind === 'folder' ? { kind: 'folder' as const, id: e.folder.id, items: e.items.map(ref) } : ref(e));
  }

  private folder(userId: string, id: string) {
    const row = this.db.get<{ id: string; name: string; art: string | null }>(
      'SELECT id, name, art FROM library_folders WHERE id = ? AND user_id = ?', id, userId);
    if (!row) throw notFound('folder');
    return row;
  }

  createFolder(userId: string, name: string) {
    const id = newId();
    const now = this.now();
    this.db.transaction(() => {
      // Everything gets a place first, so the new folder (which has none) is the one on top.
      this.arrange(userId, this.current(userId));
      this.db.run('INSERT INTO library_folders (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, userId, name, now, now);
    });
    return this.folder(userId, id);
  }

  renameFolder(userId: string, id: string, name: string) {
    this.folder(userId, id);
    this.db.run('UPDATE library_folders SET name = ?, updated_at = ? WHERE id = ?', name, this.now(), id);
    return this.folder(userId, id);
  }

  setFolderCover(userId: string, id: string, image: Uint8Array) {
    this.folder(userId, id);
    const art = this.artwork.store(image, this.now());
    if (!art) throw badRequest('That is not a picture (JPEG, PNG, WebP or GIF)');
    this.db.run('UPDATE library_folders SET art = ?, updated_at = ? WHERE id = ?', art, this.now(), id);
    return this.folder(userId, id);
  }

  /** What the folder held goes back to the library where the folder was, in the folder's order. */
  deleteFolder(userId: string, id: string) {
    this.folder(userId, id);
    this.db.transaction(() => {
      const flat = this.current(userId).flatMap((e) => (e.kind === 'folder' && e.id === id ? e.items : [e]));
      this.db.run('DELETE FROM library_folders WHERE id = ?', id);
      this.arrange(userId, flat);
    });
  }
}
