import type { Track } from '@slopify/contract';
import { Fragment, type MouseEvent, useEffect, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { toggleLike } from '../../state/actions.ts';
import { useLiked } from '../../state/likes.ts';
import { intents, session } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { Heart, PauseGlyph, PlayGlyph } from '../controls/icons.tsx';
import { type MenuAt, TrackMenu } from './trackMenu.tsx';

// Touch screens that are not phones (the iPad runs the desktop layout): no
// hover to reveal the play button and no double-tap, so a tap on the row
// plays there too.
export function useTouch() {
  const [touch, setTouch] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)');
    const on = (e: MediaQueryListEvent) => setTouch(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return touch;
}

// "A, B, C" where each name is its own link (footer, now-playing view, rows).
// The links are INLINE spans, not buttons: an inline-block button that spills
// past an ellipsized line is hidden whole by the ellipsis yet stays clickable
// in the blank space after it, so a narrow row opened an artist you could not
// see. Inline text ellipsizes character by character and clips its hit area.
export function ArtistLinks({ artists, fallback = '', link = true, className = 'rowlink', onOpen }: {
  artists: Track['artists'];
  fallback?: string;
  /** False: plain text. */
  link?: boolean;
  className?: string;
  /** Something to do on the way to the artist's page (close what is in front of it). */
  onOpen?: () => void;
}) {
  const list = artists.filter((a) => a.name);
  if (!list.length) return <>{fallback}</>;
  const open = (id: string) => { onOpen?.(); navigate(to.artist(id)); };
  return (
    <>
      {list.map((a, i) => (
        <Fragment key={a.id || a.name}>
          {a.id && link ? (
            <span
              className={className} role="button" tabIndex={0}
              onClick={(e) => { e.stopPropagation(); open(a.id); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(a.id); } }}
            >{a.name}</span>
          ) : a.name}
          {i < list.length - 1 ? ', ' : ''}
        </Fragment>
      ))}
    </>
  );
}

// Spotify's subtle "now playing" mark: three animated bars in the index column.
export const NowPlayingBars = () => (
  <span className="npbars" aria-label={t('Now playing')}><i /><i /><i /></span>
);

const Dots = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">
    <path d="M3 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6.5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z" />
  </svg>
);

// Minutes never roll over into hours: the column is five characters wide.
const minutes = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export interface TrackRowProps {
  track: Track;
  /** The number shown. Left out: none (rows that are not part of a numbered list). */
  index?: number;
  onPlay: () => void;
  showAlbum?: boolean;
  showArt?: boolean;
  /** When the song came into the list it is shown in. The row has no column for it. */
  addedAt?: number | null;
  /** The row is in a playlist the listener can edit: its menu offers "Remove from this playlist". */
  playlist?: { id: string; itemId: string };
  /** The row is a place in the queue: lit when that place is playing, not whenever the song is. */
  entryId?: string;
  /** In place of the artist line. Null: no second line (on an artist's own page the artist line is redundant; Spotify's Popular rows show the title alone). */
  subtitle?: string | null;
  /** Marked out: the song a link pointed at, or the one the arrow keys are on. */
  highlight?: boolean;
  /** Touch only: a tap on the row goes here, not to play (search rows open the song's album). */
  onOpen?: () => void;
}

/** One track row, used by albums, artists, playlists, search, Liked Songs and the queue. */
export function TrackRow({ track, index, onPlay, showAlbum = true, showArt = false, playlist, entryId, subtitle, highlight = false, onOpen }: TrackRowProps) {
  // {x, y} while the context menu is open (from the dots button or a right-click).
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const phone = isMobile.use();
  const touch = useTouch();
  const tap = phone || touch;
  const liked = useLiked(track.id);
  const active = session.use((s) => (entryId ? s?.current?.id === entryId : s?.current?.track.id === track.id));
  const isPlaying = session.use((s) => !!s?.playing) && active;

  const play = active ? () => void intents.toggle() : onPlay;
  const openMenuAt = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY }); };
  const openAlbum = (e: MouseEvent) => { e.stopPropagation(); navigate(to.album(track.album.id)); };

  return (
    <div
      className={`trackrow ${active ? 'active' : ''} ${highlight ? 'hi' : ''}`}
      // Mouse only: on a phone a tap already plays, and two quick taps would
      // also fire a double-click and play it twice.
      onDoubleClick={tap ? undefined : onPlay}
      onContextMenu={openMenuAt}
      // Phone: the number / play button is hidden, so a tap on the row itself
      // plays (Spotify); the same on any touch screen (iPad), where there is
      // no hover or double-click. Buttons, links and the art keep their own
      // taps. Mouse stays double-click.
      onClick={tap ? (e) => { if ((e.target as Element).closest('button, .rowlink, .trackrow-art, .ctxmenu')) return; (active ? play : onOpen || onPlay)(); } : undefined}
    >
      <button
        className="trackrow-n"
        onClick={play}
        title={isPlaying ? t('Pause') : t('Play')}
      >
        <span className="trackrow-idx">{isPlaying ? <NowPlayingBars /> : index}</span>
        {/* Hovering the row that is playing offers pause (the two bars), like Spotify. */}
        <span className="trackrow-playglyph">{isPlaying ? <PauseGlyph size={14} /> : <PlayGlyph size={14} />}</span>
      </button>

      {showArt && (
        <img
          className="trackrow-art link"
          src={artUrl(track.art, 160) ?? undefined} alt="" loading="lazy"
          title={track.album.title || t('Open album')}
          onClick={openAlbum}
        />
      )}

      <span className="trackrow-name">
        <span>{track.title}</span>
        {subtitle ? <small>{subtitle}</small> : subtitle === undefined && (
          <small>
            {/* Phone: plain text, so a tap on the artist line plays the row like
                Spotify; "Go to artist" lives in the ⋯ sheet. */}
            <ArtistLinks artists={track.artists} fallback={track.albumArtist.name} link={!phone} />
          </small>
        )}
      </span>

      {showAlbum
        ? <button className="trackrow-album rowlink" onClick={openAlbum}>{track.album.title}</button>
        : <span className="trackrow-album" />}

      <button
        className={`trackrow-like ${liked ? 'on' : ''}`}
        onClick={(e) => { e.stopPropagation(); void toggleLike(track); }}
        title={liked ? t('Remove from Liked Songs') : t('Save to Liked Songs')}
      >
        <Heart on={liked} />
      </button>

      <span className="trackrow-dur">{minutes(track.durationMs)}</span>

      <span className="trackrow-menu">
        <button
          className="trackrow-more"
          onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, y: r.bottom + 4, fromButton: true }); }}
          title={t('More options')}
        >
          <Dots />
        </button>
        {menu && <TrackMenu track={track} at={menu} playlist={playlist} entryId={entryId} onClose={() => setMenu(null)} />}
      </span>
    </div>
  );
}
