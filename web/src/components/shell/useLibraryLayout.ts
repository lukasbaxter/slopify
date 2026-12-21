// What the library list shows and in which order: pinned things first, open
// folders followed by what they hold, or one flat list under a filter or a
// search. Dragging a row changes the arrangement.
import { type RefObject, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLibraryDrag } from '../../lib/libraryDrag.ts';
import { type Row, drop, find, fits, flatten, idOf, nameOf, rowsOf } from '../../lib/libraryTree.ts';
import { createStore, kept } from '../../lib/store.ts';
import { arrange, yourLibrary } from '../../state/library.ts';
import { prefs, updatePrefs } from '../../state/prefs.ts';

export type LibraryKind = 'playlist' | 'album' | 'artist';
export interface LibraryView { filter: LibraryKind | null; query: string; grid: boolean }

// Which folders are open is this device's own (like the grid / list view).
const OPEN_KEY = 'slopify.libOpenFolders';
const openFolders = createStore<ReadonlySet<string>>(new Set(kept.read<string[]>(OPEN_KEY, [])));
export function toggleFolder(id: string) {
  const next = new Set(openFolders.get());
  if (!next.delete(id)) next.add(id);
  openFolders.set(next);
  kept.write(OPEN_KEY, [...next]);
}

/** The pinned entries (they float above the rest), kept with the account's settings. */
export function usePinned() {
  const list = prefs.use((p) => p.libraryPinned);
  const pinned = useMemo(() => new Set(Array.isArray(list) ? (list as string[]) : []), [list]);
  const togglePin = (id: string) => void updatePrefs({ libraryPinned: pinned.has(id) ? [...pinned].filter((x) => x !== id) : [...pinned, id] }).catch(() => {});
  return { pinned, togglePin };
}

interface Options {
  listRef: RefObject<HTMLElement | null>;
  view: LibraryView;
  /** False while something in the list is being named. */
  canDrag: boolean;
  onHold: (hold: { id: string; x: number; y: number }) => void;
}

export function useLibraryLayout({ listRef, view, canDrag, onHold }: Options) {
  const items = yourLibrary.use((l) => l.items);
  const open = openFolders.use();
  const { pinned, togglePin } = usePinned();
  // While a folder is being dragged it shows shut: it moves as one row.
  const [shut, setShut] = useState<string | null>(null);
  const isOpen = (id: string) => open.has(id) && id !== shut;

  const top = useMemo(() => [...items.filter((e) => pinned.has(idOf(e))), ...items.filter((e) => !pinned.has(idOf(e)))], [items, pinned]);
  const q = view.query.trim().toLowerCase();
  // A filter or a search: one flat list, what is in folders included (and no
  // dragging: the order shown is not the whole library).
  const flat = Boolean(view.filter || q);
  const rows: Row[] = flat
    ? flatten(top)
      .filter((e) => (!view.filter || e.kind === view.filter) && (!q || nameOf(e).toLowerCase().includes(q)))
      .map((entry) => ({ id: idOf(entry), entry, parent: null, depth: 0 }))
    : rowsOf(top, isOpen);
  const shown = useRef(rows);
  shown.current = rows;

  const drag = useLibraryDrag({
    listRef,
    enabled: canDrag && !flat,
    onHold,
    canEnter: (id, folderId) => fits(find(top, id), shown.current.find((r) => r.id === folderId)),
    onLift: (id) => { if (open.has(id)) flushSync(() => setShut(id)); },
    onEnd: () => setShut(null),
    onDrop: ({ id, to, into, rows: order }) => {
      const next = drop(top, shown.current, { id, to, into, order }, isOpen);
      // Committed before the drag lets go of the rows, so they are measured in their new places.
      flushSync(() => { setShut(null); void arrange(next); });
    },
  });

  return { rows, flat, isOpen, pinned, togglePin, drag };
}
