// One line of the library list: Liked Songs, a folder, or a playlist, album or artist.
import type { CSSProperties, MouseEvent, PointerEvent } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import type { Folder, Row, Saved } from '../../lib/libraryTree.ts';
import { navigate, to } from '../../lib/router.ts';
import { likedCount } from '../../state/library.ts';
import { isMobile } from '../../state/ui.ts';
import { Icon, LikedCover, Pin } from './libraryIcons.tsx';
import { toggleFolder } from './useLibraryLayout.ts';

interface Handlers {
  onContextMenu: (ev: MouseEvent) => void;
  onPointerDown: (ev: PointerEvent) => void;
}

// Each level of folders sets its things in a step further (the first step is the stylesheet's).
function indent(depth: number, mobile: boolean): CSSProperties | undefined {
  return depth > 1 ? { paddingLeft: depth * (mobile ? 20 : 24) } : undefined;
}

export function LikedRow({ onContextMenu }: Pick<Handlers, 'onContextMenu'>) {
  const count = likedCount.use();
  return (
    <button className="libitem" onClick={() => navigate(to.liked())} onContextMenu={onContextMenu} title={t('Liked Songs')}>
      <LikedCover />
      <span className="libitem-text">
        <span className="libitem-name">{t('Liked Songs')}</span>
        <span className="libitem-sub"><Pin />{t('Playlist')}{count != null ? ` • ${t('{n} songs', { n: count })}` : ''}</span>
      </span>
    </button>
  );
}

export function FolderRow({ row, open, ...handlers }: { row: Row & { entry: Folder }; open: boolean } & Handlers) {
  const mobile = isMobile.use();
  const { folder, items } = row.entry;
  const art = artUrl(folder.art, 160);
  return (
    <button className={`libitem libfolder ${open ? 'open' : ''} ${row.parent ? 'infolder' : ''}`} style={indent(row.depth, mobile)}
      data-lib-row={row.id} data-lib-folder="" onClick={() => toggleFolder(row.id)} {...handlers} title={folder.name} aria-expanded={open}>
      {art
        ? <img className="libfolder-art" src={art} alt="" loading="lazy" draggable={false} />
        : <span className="ph libfolder-art"><Icon name={open ? 'folderOpen' : 'folder'} size={mobile ? 28 : 24} /></span>}
      <span className="libitem-text">
        <span className="libitem-name">{folder.name}</span>
        <span className="libitem-sub">{`${t('Folder')} • ${t('{n} items', { n: items.length })}`}</span>
      </span>
    </button>
  );
}

const about = (e: Saved) =>
  e.kind === 'album' ? { name: e.album.title, art: e.album.art, path: to.album(e.album.id), sub: `${t('Album')} • ${e.album.artist.name}` }
  : e.kind === 'artist' ? { name: e.artist.name, art: e.artist.art, path: to.artist(e.artist.id), sub: t('Artist') }
  : { name: e.playlist.name, art: e.playlist.art, path: to.playlist(e.playlist.id), sub: `${t('Playlist')}${e.playlist.trackCount ? ` • ${t('{n} songs', { n: e.playlist.trackCount })}` : ''}` };

export function EntryRow({ row, pinned, ...handlers }: { row: Row & { entry: Saved }; pinned: boolean } & Handlers) {
  const mobile = isMobile.use();
  const { name, art, path, sub } = about(row.entry);
  const src = artUrl(art, 160);
  return (
    <button className={`libitem ${row.entry.kind === 'artist' ? 'round' : ''} ${row.parent ? 'infolder' : ''}`} style={indent(row.depth, mobile)}
      data-lib-row={row.id} onClick={() => navigate(path)} {...handlers} title={name}>
      {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <div className="ph" />}
      <span className="libitem-text">
        <span className="libitem-name">{name}</span>
        <span className="libitem-sub">{pinned && <Pin />}{sub}</span>
      </span>
    </button>
  );
}
