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
/** A folder holds things and folders, which hold things and folders, MAX_DEPTH levels down. */
export type Node = Ref | { kind: 'folder'; id: string; items: Node[] };
export type Arrangement = Node[];

const MAX = 20_000;
/** A folder at the top is level 1. */
export const MAX_DEPTH = 5;
const key = (kind: string, id: string) => `${kind}:${id}`;
const count = (nodes: Node[]): number => nodes.reduce((n, node) => n + 1 + (node.kind === 'folder' ? count(node.items) : 0), 0);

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

  /** Where everything is, as stored: each folder's children in order, and what is at the top. */
  private places(userId: string, mine: Set<string>) {
    const rows = this.db.all<{ kind: Kind | 'folder'; item_id: string; folder_id: string | null }>(
      'SELECT kind, item_id, folder_id FROM library_places WHERE user_id = ? ORDER BY position, item_id', userId);
    const parentOf = new Map(rows.filter((r) => r.kind === 'folder' && mine.has(r.item_id)).map((r) => [r.item_id, r.folder_id]));
    /** How deep a folder is, or 0 when its chain of folders does not reach the top (a loop, a folder that is gone) or is too long. */
    const level = (id: string): number => {
      let depth = 1;
      for (let at = parentOf.get(id) ?? null; at !== null; at = parentOf.get(at) ?? null) {
        if (!mine.has(at) || ++depth > MAX_DEPTH) return 0;
      }
      return depth;
    };
    const children = new Map<string | null, { kind: Kind | 'folder'; id: string }[]>();
    for (const r of rows) {
      if (r.kind === 'folder' && !mine.has(r.item_id)) continue;
      // What cannot stay where it is said to be is at the top.
      let parent = r.folder_id !== null && mine.has(r.folder_id) && level(r.folder_id) > 0 ? r.folder_id : null;
      if (r.kind === 'folder' && (level(r.item_id) === 0 || level(r.item_id) > MAX_DEPTH)) parent = null;
      children.set(parent, [...(children.get(parent) ?? []), { kind: r.kind, id: r.item_id }]);
    }
    return children;
  }

  get(userId: string) {
    const saved = this.saved(userId);
    type SavedEntry = NonNullable<ReturnType<typeof saved.get>>['entry'];
    type Entry = SavedEntry | { kind: 'folder'; folder: { id: string; name: string; art: string | null }; items: Entry[] };
    const folders = new Map(this.folders(userId).map((f) => [f.id, { at: f.created_at, folder: { id: f.id, name: f.name, art: f.art } }]));
    const children = this.places(userId, new Set(folders.keys()));
    const seen = new Set<string>();
    const build = (parent: string | null): Entry[] => {
      const out: Entry[] = [];
      for (const c of children.get(parent) ?? []) {
        const k = key(c.kind, c.id);
        if (seen.has(k)) continue;
        if (c.kind === 'folder') {
          seen.add(k);
          out.push({ kind: 'folder', folder: folders.get(c.id)!.folder, items: build(c.id) });
        } else if (saved.has(k)) {
          seen.add(k);
          out.push(saved.get(k)!.entry);
        }
      }
      return out;
    };
    const placed = build(null);
    // No place yet: at the top, newest first.
    const fresh: { at: number; entry: Entry }[] = [];
    for (const [k, s] of saved) if (!seen.has(k)) fresh.push(s);
    for (const [id, f] of folders) if (!seen.has(key('folder', id))) fresh.push({ at: f.at, entry: { kind: 'folder', folder: f.folder, items: build(id) } });
    fresh.sort((a, b) => b.at - a.at);
    return { items: [...fresh.map((f) => f.entry), ...placed] };
  }

  /** Stores the arrangement, putting right what does not fit. */
  arrange(userId: string, items: Arrangement) {
    if (count(items) > MAX) throw badRequest(`Your Library holds at most ${MAX} things`);
    const saved = this.saved(userId);
    const mine = new Set(this.folders(userId).map((f) => f.id));
    const before = this.places(userId, mine);
    /** A folder as it was, with all that was in it. */
    const asItWas = (id: string, guard = new Set<string>()): Node[] =>
      (before.get(id) ?? []).flatMap((c): Node[] => {
        if (c.kind !== 'folder') return [{ kind: c.kind, id: c.id }];
        if (guard.has(c.id)) return [];
        guard.add(c.id);
        return [{ kind: 'folder', id: c.id, items: asItWas(c.id, guard) }];
      });

    const seen = new Set<string>();
    // Named twice: the first place counts. Not saved (any more): left out.
    const take = (ref: { kind: string; id: string }) => {
      const k = key(ref.kind, ref.id);
      if (seen.has(k) || (ref.kind !== 'folder' && !saved.has(k))) return false;
      seen.add(k);
      return true;
    };
    type Folder = { kind: 'folder'; id: string; items: Node[] };
    const top: Node[] = [];
    /** `level`: how deep a folder in this list would be. */
    const place = (nodes: Node[], level: number, out: Node[]) => {
      for (const node of nodes) {
        if (node.kind !== 'folder') {
          if (take(node)) out.push(node);
        } else if (!mine.has(node.id) || !take(node)) {
          // A folder another device deleted meanwhile (or one named twice): what it held goes where it was.
          place(node.items, level, out);
        } else {
          const folder: Folder = { kind: 'folder', id: node.id, items: [] };
          // Deeper than folders go: it moves to the top.
          (level > MAX_DEPTH ? top : out).push(folder);
          place(node.items, level > MAX_DEPTH ? 2 : level + 1, folder.items);
        }
      }
    };
    place(items, 1, top);
    // A folder the arrangement left out keeps what it held, and goes first.
    // Outer folders before the ones inside them, so that those stay inside.
    const parentBefore = new Map<string, string | null>();
    for (const [parent, list] of before) for (const c of list) if (c.kind === 'folder') parentBefore.set(c.id, parent);
    const depthBefore = (id: string) => {
      let depth = 1;
      for (let at = parentBefore.get(id) ?? null; at !== null && depth <= MAX_DEPTH; at = parentBefore.get(at) ?? null) depth++;
      return depth;
    };
    for (const id of [...mine].sort((x, y) => depthBefore(x) - depthBefore(y))) {
      if (seen.has(key('folder', id))) continue;
      seen.add(key('folder', id));
      const folder: Folder = { kind: 'folder', id, items: [] };
      top.unshift(folder);
      place(asItWas(id), 2, folder.items);
    }

    this.db.transaction(() => {
      this.db.run('DELETE FROM library_places WHERE user_id = ?', userId);
      const store = (nodes: Node[], folder: string | null) =>
        nodes.forEach((node, position) => {
          this.db.run('INSERT INTO library_places (user_id, kind, item_id, folder_id, position) VALUES (?, ?, ?, ?, ?)', userId, node.kind, node.id, folder, position);
          if (node.kind === 'folder') store(node.items, node.id);
        });
      store(top, null);
    });
    return this.get(userId);
  }

  /** The arrangement as it is now, in the shape `arrange` takes. */
  private current(userId: string): Arrangement {
    type Entry = ReturnType<YourLibrary['get']>['items'][number];
    const node = (e: Entry): Node =>
      e.kind === 'folder'
        ? { kind: 'folder', id: e.folder.id, items: e.items.map(node) }
        : { kind: e.kind, id: ((e as unknown as Record<string, { id: string }>)[e.kind]!).id };
    return this.get(userId).items.map(node);
  }

  private folder(userId: string, id: string) {
    const row = this.db.get<{ id: string; name: string; art: string | null }>(
      'SELECT id, name, art FROM library_folders WHERE id = ? AND user_id = ?', id, userId);
    if (!row) throw notFound('folder');
    return row;
  }

  /** A new, empty folder: first at the top, or first in `parent`. */
  createFolder(userId: string, name: string, parent?: string) {
    const id = newId();
    const now = this.now();
    this.db.transaction(() => {
      // Everything gets a place first, so the new folder (which has none) is the one on top.
      const tree = this.arrange(userId, this.current(userId));
      if (parent !== undefined) {
        this.folder(userId, parent);
        const levelOf = (nodes: typeof tree.items, level: number): number =>
          nodes.reduce((found, n) => found || (n.kind !== 'folder' ? 0 : n.folder.id === parent ? level : levelOf(n.items as typeof tree.items, level + 1)), 0);
        if (levelOf(tree.items, 1) >= MAX_DEPTH) throw badRequest(`Folders go ${MAX_DEPTH} levels deep, no further`);
      }
      this.db.run('INSERT INTO library_folders (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, userId, name, now, now);
      if (parent !== undefined) {
        this.db.run('UPDATE library_places SET position = position + 1 WHERE user_id = ? AND folder_id = ?', userId, parent);
        this.db.run("INSERT INTO library_places (user_id, kind, item_id, folder_id, position) VALUES (?, 'folder', ?, ?, 0)", userId, id, parent);
      }
    });
    return this.folder(userId, id);
  }

  /**
   * Puts something saved into the folder at a path of names ("Years", "2016"),
   * first in it. Folders that are missing are made; one of the same name at
   * the same level is used.
   */
  placeIn(userId: string, ref: Ref, names: string[]) {
    if (names.length > MAX_DEPTH) throw badRequest(`Folders go ${MAX_DEPTH} levels deep, no further`);
    this.db.transaction(() => {
      let parent: string | undefined;
      for (const name of names) {
        type Entry = ReturnType<YourLibrary['get']>['items'][number];
        const find = (list: Entry[], inside: string | undefined): Entry[] | null => {
          if (inside === undefined) return list;
          for (const e of list) {
            if (e.kind !== 'folder') continue;
            const found = e.folder.id === inside ? (e.items as Entry[]) : find(e.items as Entry[], inside);
            if (found) return found;
          }
          return null;
        };
        const here: Entry[] = find(this.get(userId).items, parent) ?? [];
        const existing = here.find((e) => e.kind === 'folder' && e.folder.name.toLowerCase() === name.toLowerCase());
        parent = existing?.kind === 'folder' ? existing.folder.id : this.createFolder(userId, name, parent).id;
      }
      const target = parent;
      const without = (nodes: Node[]): Node[] =>
        nodes.flatMap((n): Node[] => {
          if (n.kind !== 'folder') return n.kind === ref.kind && n.id === ref.id ? [] : [n];
          const items = without(n.items);
          return [{ ...n, items: n.id === target ? [ref, ...items] : items }];
        });
      const tree = without(this.current(userId));
      this.arrange(userId, target === undefined ? [ref, ...tree] : tree);
    });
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

  /** What the folder held goes where the folder was (one level up), in the folder's order. */
  deleteFolder(userId: string, id: string) {
    this.folder(userId, id);
    this.db.transaction(() => {
      const without = (nodes: Node[]): Node[] =>
        nodes.flatMap((n): Node[] => (n.kind !== 'folder' ? [n] : n.id === id ? without(n.items) : [{ ...n, items: without(n.items) }]));
      const tree = without(this.current(userId));
      this.db.run('DELETE FROM library_folders WHERE id = ?', id);
      this.arrange(userId, tree);
    });
  }
}
