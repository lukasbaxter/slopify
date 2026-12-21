// Your Library as a tree: playlists, albums and artists, some of them in
// folders, folders in folders. Everything here takes a tree and gives a new
// one back; nothing is changed in place.
import { LIBRARY_FOLDER_DEPTH, type LibraryEntry } from '@slopify/contract';

export type Folder = Extract<LibraryEntry, { kind: 'folder' }>;
export type Saved = Exclude<LibraryEntry, Folder>;
type Placed = { kind: Saved['kind']; id: string } | { kind: 'folder'; id: string; items: Placed[] };

export const idOf = (e: LibraryEntry): string =>
  e.kind === 'folder' ? e.folder.id : e.kind === 'playlist' ? e.playlist.id : e.kind === 'album' ? e.album.id : e.artist.id;
export const nameOf = (e: LibraryEntry): string =>
  e.kind === 'folder' ? e.folder.name : e.kind === 'playlist' ? e.playlist.name : e.kind === 'album' ? e.album.title : e.artist.name;

export function find(items: LibraryEntry[], id: string): LibraryEntry | undefined {
  for (const e of items) {
    if (idOf(e) === id) return e;
    const inside = e.kind === 'folder' ? find(e.items, id) : undefined;
    if (inside) return inside;
  }
  return undefined;
}

export const without = (items: LibraryEntry[], id: string): LibraryEntry[] =>
  items.filter((e) => idOf(e) !== id).map((e) => (e.kind === 'folder' ? { ...e, items: without(e.items, id) } : e));

/** The tree with one folder replaced by what `fn` makes of it (the folder changed, or the things to put in its place). */
export const inFolder = (items: LibraryEntry[], id: string, fn: (f: Folder) => LibraryEntry[]): LibraryEntry[] =>
  items.flatMap((e) => (e.kind !== 'folder' ? [e] : e.folder.id === id ? fn(e) : [{ ...e, items: inFolder(e.items, id, fn) }]));

/** Everything that is not a folder, folders opened up. */
export const flatten = (items: LibraryEntry[]): Saved[] => items.flatMap((e) => (e.kind === 'folder' ? flatten(e.items) : [e]));

/** The arrangement alone, as the server takes it. */
export const toPlaced = (items: LibraryEntry[]): Placed[] =>
  items.map((e) => (e.kind === 'folder' ? { kind: 'folder', id: e.folder.id, items: toPlaced(e.items) } : { kind: e.kind, id: idOf(e) }));

/** One line of the list: an entry, the folder it is in and how deep (0 at the top). */
export interface Row { id: string; entry: LibraryEntry; parent: string | null; depth: number }

/** The lines to show, top to bottom: an open folder is followed by what it holds. */
export function rowsOf(items: LibraryEntry[], isOpen: (id: string) => boolean, parent: string | null = null, depth = 0): Row[] {
  return items.flatMap((entry) => {
    const id = idOf(entry);
    const row: Row = { id, entry, parent, depth };
    return entry.kind === 'folder' && isOpen(id) ? [row, ...rowsOf(entry.items, isOpen, id, depth + 1)] : [row];
  });
}

// How many levels of folders an entry is by itself: none, or a folder and the deepest folder in it.
const levels = (e: LibraryEntry): number => (e.kind === 'folder' ? 1 + Math.max(0, ...e.items.map(levels)) : 0);
/** Whether an entry may go into the folder shown on `into`: folders only go so deep. */
export const fits = (entry: LibraryEntry | undefined, into: Row | undefined): boolean =>
  !!entry && !!into && into.depth + 1 + levels(entry) <= LIBRARY_FOLDER_DEPTH;

const before = (list: LibraryEntry[], nextId: string, entry: LibraryEntry): LibraryEntry[] => {
  const at = list.findIndex((e) => idOf(e) === nextId);
  return at < 0 ? [...list, entry] : [...list.slice(0, at), entry, ...list.slice(at)];
};

/**
 * The tree after a drag. `rows` are the lines as they were shown, `order`
 * their ids as the drag saw them, `to` the slot among them the dragged one
 * ends in, `into` the folder it was let go on.
 */
export function drop(items: LibraryEntry[], rows: Row[], d: { id: string; to: number; into: string | null; order: string[] }, isOpen: (id: string) => boolean): LibraryEntry[] {
  const dragged = find(items, d.id);
  if (!dragged) return items;
  const meta = new Map(rows.map((r) => [r.id, r]));
  const rest = without(items, d.id);
  // Into a folder, unless that folder is not there to take it (then nothing moves).
  const into = (folder: string, place: (list: LibraryEntry[]) => LibraryEntry[]) => (find(rest, folder) ? inFolder(rest, folder, (f) => [{ ...f, items: place(f.items) }]) : items);
  // Onto a folder: first in it.
  if (d.into) return into(d.into, (list) => [dragged, ...list]);
  const others = d.order.filter((x) => x !== d.id);
  const prev = meta.get(others[d.to - 1] ?? ''), next = meta.get(others[d.to] ?? '');
  // Between two of a folder's things (or before its first): in the folder.
  if (next?.parent && fits(dragged, meta.get(next.parent))) return into(next.parent, (list) => before(list, next.id, dragged));
  // Right under an open, empty folder: in it.
  if (prev?.entry.kind === 'folder' && isOpen(prev.id) && !prev.entry.items.length && fits(dragged, prev)) return into(prev.id, () => [dragged]);
  // At the top level, after the thing above it (or the folder that holds it).
  let anchor = prev;
  while (anchor?.parent) anchor = meta.get(anchor.parent);
  const at = anchor ? rest.findIndex((e) => idOf(e) === anchor.id) + 1 : 0;
  return [...rest.slice(0, at), dragged, ...rest.slice(at)];
}
