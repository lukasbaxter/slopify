import { type DragEvent, type PointerEvent, useRef, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { type QueueEntry, intents } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { slideOut } from '../controls/DevicePicker.tsx';
import { PlayGlyph } from '../controls/icons.tsx';
import { ArtistLinks } from '../track/TrackRow.tsx';
import { type MenuAt, TrackMenu } from '../track/trackMenu.tsx';

const Handle = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
    <path d="M3 8.25h18v1.5H3v-1.5zm0 6h18v1.5H3v-1.5z" />
  </svg>
);

/** Desktop drag and drop: the row's handlers, and how it looks meanwhile. */
export interface RowDrag {
  over: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}
/** Phone drag: the lifted row follows the finger, the rows it passes shift out of its way. */
export type Lift = { dragging: true; dy: number } | { dragging?: false; shift: number };

export interface QueueRowProps {
  entry: QueueEntry;
  active?: boolean;
  /** The row's own menu: a right-click, the ⋯, or a long-press on a phone. */
  menu?: boolean;
  /** Its position in the whole queue. */
  pos?: number;
  drag?: RowDrag;
  lift?: Lift | null;
  onHandleDown?: (e: PointerEvent<HTMLElement>) => void;
}

export function QueueRow({ entry, active = false, menu = false, pos, drag, lift = null, onHandleDown }: QueueRowProps) {
  const { track } = entry;
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const phone = isMobile.use();
  const art = artUrl(track.art, 160);
  const play = () => void intents.queuePlay(entry.id).catch(() => {});
  // A long-press opens the sheet while the finger is still down; the release
  // then synthesizes a mousedown that would count as an outside tap and close
  // it at once, so closes in the first half second are ignored.
  const openedAt = useRef(0);
  const closeMenu = () => { if (Date.now() - openedAt.current < 500) return; slideOut(document.querySelector('.ctxmenu-fixed'), () => setMenuAt(null)); };
  const openMenu = (at: MenuAt) => { openedAt.current = Date.now(); setMenuAt(at); };
  const liftStyle = lift ? (lift.dragging ? { transform: `translateY(${lift.dy}px)` } : lift.shift ? { transform: `translateY(${lift.shift}px)` } : undefined) : undefined;
  return (
    <div
      className={`qrow ${active ? 'active' : ''} ${drag?.over && !phone ? 'dropbefore' : ''} ${drag?.dragging && !phone ? 'dragging' : ''} ${lift?.dragging ? 'lifted' : ''} ${lift && !lift.dragging ? 'shifting' : ''}`}
      data-pos={pos}
      style={liftStyle}
      draggable={drag ? !phone : undefined}
      onDragStart={drag?.onDragStart} onDragOver={drag?.onDragOver} onDrop={drag?.onDrop} onDragEnd={drag?.onDragEnd}
      onContextMenu={menu ? (e) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }); } : undefined}
      onDoubleClick={play}
    >
      <button className="qrow-art" onClick={play} title={t('Play')}>
        {art ? <img src={art} alt="" loading="lazy" draggable={false} /> : <div className="ph" />}
        <span className="qrow-play"><PlayGlyph size={14} /></span>
      </button>
      <span className="qrow-text">
        <span className="qrow-title" role="button" onClick={() => navigate(to.album(track.album.id))}>
          {entry.origin === 'recommended' && <svg className="qrow-rec" viewBox="0 0 16 16" width="12" height="12" aria-label={t('Smart shuffle')}><path fill="currentColor" d="M8 0l1.6 4.8L14.4 6.4 9.6 8 8 12.8 6.4 8 1.6 6.4l4.8-1.6zM13 10l.8 2.2L16 13l-2.2.8L13 16l-.8-2.2L10 13l2.2-.8z" /></svg>}{track.title}
        </span>
        <span className="qrow-sub"><ArtistLinks artists={track.artists} fallback={track.albumArtist.name} className="rowlink" /></span>
      </span>
      {/* Phone rows open their sheet on a long-press (Spotify); the ⋯ is desktop only. */}
      {menu && !phone && (
        <button className="qrow-more" onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openMenu({ x: r.right, y: r.bottom + 4, fromButton: true }); }} title={t('More options')}>
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M3 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6.5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z" /></svg>
        </button>
      )}
      {menuAt && <TrackMenu track={track} entryId={entry.id} at={menuAt} onClose={closeMenu} />}
      {/* Phone: Spotify's drag handle at the right; HTML5 drag does not fire on touch. */}
      {onHandleDown && (
        <span className="qrow-handle" onPointerDown={onHandleDown} title={t('Drag to reorder')} aria-label={t('Drag to reorder')}><Handle /></span>
      )}
    </div>
  );
}
