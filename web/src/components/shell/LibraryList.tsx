// The list under "Your Library": Liked Songs pinned first, then the
// listener's own playlists, saved albums and followed artists, in the order
// they dragged them into, some of them in folders.
import { type MouseEvent, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import type { Folder, Row, Saved } from '../../lib/libraryTree.ts';
import { likedCount, yourLibrary } from '../../state/library.ts';
import { isMobile } from '../../state/ui.ts';
import { ContextMenu } from '../ui/ContextMenu.tsx';
import { NameForm, type Naming } from './CreateMenu.tsx';
import { EntryRow, FolderRow, LikedRow } from './LibraryRow.tsx';
import { type MenuTarget, libraryMenu } from './libraryMenu.tsx';
import { type LibraryView, useLibraryLayout } from './useLibraryLayout.ts';

interface Props {
  view: LibraryView;
  naming: Naming | null;
  onNaming: (what: Naming | null) => void;
  /** Opens the create menu (the empty list offers it). */
  onCreate: (ev: MouseEvent<HTMLElement>) => void;
}

export function LibraryList({ view, naming, onNaming, onCreate }: Props) {
  const mobile = isMobile.use();
  const loaded = yourLibrary.use((l) => l.loaded);
  const count = likedCount.use();
  const listRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; target: MenuTarget } | null>(null);
  // On a phone the name is asked full screen; here only when it is typed in the list.
  const inline = mobile ? null : naming;
  const shown = useRef<Row[]>([]);
  const { rows, flat, isOpen, pinned, togglePin, drag } = useLibraryLayout({
    listRef, view, canDrag: !inline,
    onHold: ({ id, x, y }) => { const row = shown.current.find((r) => r.id === id); if (row) setMenu({ x, y, target: row.entry }); },
  });
  shown.current = rows;

  const openMenu = (target: MenuTarget) => (ev: MouseEvent) => {
    ev.preventDefault(); ev.stopPropagation();
    // A finger held on a row: the menu comes when it lifts without moving (a drag otherwise).
    if (drag.pending()) return;
    setMenu({ x: ev.clientX, y: ev.clientY, target });
  };

  const { filter } = view;
  const q = view.query.trim().toLowerCase();
  const showLiked = (!filter || filter === 'playlist') && (!q || t('Liked Songs').toLowerCase().includes(q));
  const none = !rows.length && loaded;

  return (
    <div className={`liblist ${view.grid ? 'grid' : ''}`} ref={listRef} data-own-press={!flat ? '' : undefined}>
      {inline && inline.kind !== 'rename' && <NameForm naming={inline} onClose={() => onNaming(null)} />}
      {/* Where a dragged row lands (the drag moves it). */}
      <div className="libdrop" aria-hidden="true" />

      {showLiked && <LikedRow onContextMenu={openMenu({ kind: 'liked' })} />}

      {rows.map((row) => {
        if (inline?.kind === 'rename' && inline.id === row.id) return <NameForm key={row.id} naming={inline} onClose={() => onNaming(null)} />;
        const handlers = { onContextMenu: openMenu(row.entry), onPointerDown: drag.onPointerDown(row.id) };
        return row.entry.kind === 'folder'
          ? <FolderRow key={row.id} row={row as Row & { entry: Folder }} open={isOpen(row.id)} {...handlers} />
          : <EntryRow key={row.id} row={row as Row & { entry: Saved }} pinned={pinned.has(row.id)} {...handlers} />;
      })}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={libraryMenu(menu.target, { pinned, togglePin, renameFolder: (f) => onNaming({ kind: 'rename', id: f.id, name: f.name }) })} />
      )}

      {none && count != null && !q && (!filter || filter === 'playlist') && (mobile ? (
        <div className="libempty">
          <b>{t('Create your first playlist')}</b>
          <p>{t("It's easy, we'll help you.")}</p>
          <button onClick={onCreate}>{t('Create playlist')}</button>
        </div>
      ) : (
        <p className="devicemenu-empty">
          {t('Create your first playlist with the + button.')}
        </p>
      ))}
      {q && !showLiked && !rows.length && (
        <div className="libempty">
          <b>{t('Couldn’t find “{query}”', { query: view.query.trim() })}</b>
          <p>{t('Try a different playlist, album or artist name.')}</p>
        </div>
      )}
      {!q && mobile && filter === 'artist' && none && (
        <div className="libempty">
          <b>{t('No artists yet')}</b>
          <p>{t('Follow an artist and they show up here.')}</p>
        </div>
      )}
      {!q && mobile && filter === 'album' && none && (
        <div className="libempty">
          <b>{t('Save your first album')}</b>
          <p>{t('Add an album to Your Library and it shows up here.')}</p>
        </div>
      )}
    </div>
  );
}
