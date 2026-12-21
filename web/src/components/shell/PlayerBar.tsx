// The bar along the bottom: what is playing, the transport and seek bar, and
// the buttons for lyrics, queue, devices, volume and the full-screen player.
// On the phone the same markup is the mini player card.
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { clampLightness, vibrantColor } from '../../lib/color.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { local } from '../../player/output.ts';
import { toggleLike } from '../../state/actions.ts';
import { useLiked } from '../../state/likes.ts';
import { session } from '../../state/session.ts';
import { type PanelMode, fullScreen, isMobile, panel } from '../../state/ui.ts';
import { DevicePicker, deviceShape, elsewhereLabel } from '../controls/DevicePicker.tsx';
import { SeekBar } from '../controls/SeekBar.tsx';
import { Transport } from '../controls/Transport.tsx';
import { VolumeControl } from '../controls/VolumeControl.tsx';
import { CastGlyph, DeviceIcon, ExpandGlyph, Heart, LyricsGlyph, QueueGlyph } from '../controls/icons.tsx';
import { QualityBadge, useQuality } from '../track/QualityBadge.tsx';
import { ArtistLinks } from '../track/TrackRow.tsx';
import { useTrackMenu } from '../track/trackMenu.tsx';
import { ContextMenu } from '../ui/ContextMenu.tsx';
import { Marquee } from '../ui/Marquee.tsx';
import { useShortcuts } from './useShortcuts.ts';

/** The green "Playing on X" line under the bar while the sound is on another device. */
export function PlayingElsewhereBar() {
  const label = session.use(elsewhereLabel);
  const kind = session.use((s) => s?.device?.kind);
  if (!label) return null;
  const device = session.get()!.device!;
  return (
    <div className="playing-elsewhere">
      {kind === 'speaker' ? <CastGlyph /> : <DeviceIcon shape={deviceShape(device)} size={15} />}
      <Marquee as="span" className="elsewhere-text" text={t('Playing on {name}', { name: label })} />
    </div>
  );
}

// Spotify's mini player is a card tinted with the cover's colour; the desktop
// footer ignores this (black), the phone CSS reads --mini.
function useMiniTint(art: string | null): string | null {
  const [mini, setMini] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!art) { setMini(null); return undefined; }
    void vibrantColor(art).then((rgb) => { if (alive) setMini(rgb ? `rgb(${clampLightness(rgb).join(',')})` : null); });
    return () => { alive = false; };
  }, [art]);
  return mini;
}

/** The cover, title, artists and heart of the current song. */
function NowPlaying({ art }: { art: string | null }) {
  const phone = isMobile.use();
  // Keyed on the song, not the session: the session changes with every report.
  const track = session.use((s) => s?.current?.track ?? null);
  const elsewhere = session.use(elsewhereLabel);
  const liked = useLiked(track?.id);
  const quality = useQuality();
  // Right-click (two-finger click) on the cover or title: the song's menu, as on its row.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuItems = useTrackMenu(track);
  const openMenu = (e: MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); };

  return (
    <div className="player-now" onContextMenu={phone || !track ? undefined : openMenu}>
      {menu && track && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {art ? (
        <img
          // Keyed by the image so a track change never shows the previous cover next to the new title.
          key={art}
          className={`player-art ${track ? 'clickable' : ''}`}
          src={art}
          alt=""
          title={t('Go to album')}
          onClick={phone || !track ? undefined : () => navigate(to.album(track.album.id))}
        />
      ) : (
        <div className="player-art placeholder" />
      )}
      <div className={phone ? 'player-meta' : 'player-meta capped'}>
        {/* Desktop: the text has a fixed room; what is longer scrolls back and forth. */}
        {phone ? <div className="player-title">{track?.title || t('Nothing playing')}</div> : <Marquee className="player-title" text={track?.title || t('Nothing playing')} />}
        {/* Phone, sound elsewhere: Spotify puts the device line inside the card, in green. */}
        {phone && elsewhere ? (
          <div className="player-artist player-elsewhere"><CastGlyph /><Marquee as="span" className="elsewhere-text" text={t('Playing on {name}', { name: elsewhere })} /></div>
        ) : !phone ? (
          <Marquee className="player-artist" text={track?.artists.map((x) => x.name).join(', ') ?? ''}>
            {track ? <ArtistLinks artists={track.artists} className="linkish" /> : ''}
          </Marquee>
        ) : (
          <div className="player-artist">
            {/* Phone: plain text, so a tap anywhere on the card opens now
                playing (Spotify); the artist link lives on that screen. */}
            {phone ? (track?.artists.map((a) => a.name).join(', ') ?? '') : ''}
          </div>
        )}
        {!phone && <QualityBadge quality={quality} />}
      </div>
      {track && (
        <button
          className={`trackrow-like ${liked ? 'on' : ''}`}
          style={{ opacity: 1 }}
          onClick={() => void toggleLike(track)}
          title={liked ? t('Remove from Liked Songs') : t('Save to Liked Songs')}
        >
          <Heart on={liked} />
        </button>
      )}
    </div>
  );
}

function PanelButton({ mode, title, children }: { mode: Exclude<PanelMode, null>; title: string; children: ReactNode }) {
  const open = panel.use();
  return (
    <button className={`icon-btn ${open === mode ? 'on' : ''}`} onClick={() => panel.set(open === mode ? null : mode)} title={title}>
      {children}
    </button>
  );
}

export function PlayerBar() {
  useShortcuts();
  const error = local.use((l) => l.error);
  const art = session.use((s) => artUrl(s?.current?.track.art, 160));
  const mini = useMiniTint(art);

  return (
    <>
      <footer className="player">
        {error && (
          <div className="player-error" onClick={() => local.set((l) => ({ ...l, error: null }))} title={t('Dismiss')}>
            {error}
          </div>
        )}
        <div
          className="player-row"
          style={mini ? ({ '--mini': mini } as CSSProperties) : undefined}
          // Phone: the bar is one big button into the now-playing view; its own
          // controls (play, heart, links) still win.
          onClick={(e) => { if ((e.target as Element).closest('button, input, a, [role=button]')) return; if (isMobile.get()) fullScreen.set(true); }}
        >
          <NowPlaying art={art} />

          <div className="player-controls">
            <Transport />
            <SeekBar />
          </div>

          <div className="player-right">
            <PanelButton mode="lyrics" title={t('Lyrics')}><LyricsGlyph size={18} /></PanelButton>
            <PanelButton mode="queue" title={t('Queue')}><QueueGlyph /></PanelButton>
            <DevicePicker />
            <VolumeControl />
            <button className="icon-btn" onClick={() => fullScreen.set(true)} title={t('Now playing view')}><ExpandGlyph /></button>
          </div>
        </div>
      </footer>
      <PlayingElsewhereBar />
    </>
  );
}
