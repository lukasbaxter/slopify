import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { artUrl } from '../../api/client.ts';
import { vibrantColor } from '../../lib/color.ts';
import { t } from '../../lib/i18n.ts';
import { to } from '../../lib/router.ts';
import { kept } from '../../lib/store.ts';
import { audioTap } from '../../player/output.ts';
import { toggleLike } from '../../state/actions.ts';
import { useLiked } from '../../state/likes.ts';
import { prefs, updatePrefs } from '../../state/prefs.ts';
import { intents, isOutput, session } from '../../state/session.ts';
import { fullScreen, isMobile, panel } from '../../state/ui.ts';
import { DevicePicker, slideOut } from '../controls/DevicePicker.tsx';
import { Heart, LyricsGlyph, NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph } from '../controls/icons.tsx';
import { ShuffleButton, ask, cycleRepeat, togglePlay } from '../controls/Transport.tsx';
import { QualityBadge, useQuality } from '../track/QualityBadge.tsx';
import { ArtistLinks } from '../track/TrackRow.tsx';
import { ContextMenu } from '../ui/ContextMenu.tsx';
import { Marquee } from '../ui/Marquee.tsx';
import { leaveFullScreen, leaveFullScreenTo } from './fullScreenHistory.ts';
import { CrossfadeBg, FsSeek, FsVolume, useSteadyArt } from './fsParts.tsx';
import { Lyrics } from './Lyrics.tsx';
import { VizGlyph, useNowPlayingMenu, vizMenu } from './nowPlayingMenu.tsx';
import { usePlayingFrom } from './usePlayingFrom.ts';
import { DEFAULT_VIZ, Visualizer, type VizSettings } from './Visualizer.tsx';

type Tab = 'album' | 'lyrics' | 'viz';
const TAB_KEY = 'slopify.fsTab';

// Spotify's 24pt line glyphs for the phone's top and bottom rows.
const Dots = <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M4.5 13.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm7.5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm7.5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z" /></svg>;
const QueueLines = <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M22.5 21.75h-21v-1.5h21v1.5zm0-6.75h-21v-1.5h21V15zM1.5 5.25A3 3 0 0 1 4.5 2.25h15a3 3 0 0 1 0 6h-15a3 3 0 0 1-3-3zm3-1.5a1.5 1.5 0 0 0 0 3h15a1.5 1.5 0 0 0 0-3h-15z" /></svg>;

// Flat icon tabs: vinyl = album, note = lyrics, wave = visualizer.
const TABS: [Tab, () => string, ReactNode][] = [
  ['album', () => t('Album'), <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.25" /><circle cx="12" cy="12" r="5.75" strokeOpacity=".55" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /></svg>],
  ['lyrics', () => t('Lyrics'), <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M20 2.5a1 1 0 0 0-1.2-1L9.3 3.6A1 1 0 0 0 8.5 4.6v10.2A3.7 3.7 0 0 0 6.5 14a3.5 3.5 0 1 0 3.5 3.5V8.3l8-1.7v6.2a3.7 3.7 0 0 0-2-.8 3.5 3.5 0 1 0 3.5 3.5V2.5z" /></svg>],
  ['viz', () => t('Visualizer'), <VizGlyph size={20} />],
];

// Swipe down on the now-playing screen closes it (Spotify). The sheet follows
// the finger, then either snaps back or drops away.
function useSwipeDown(on: boolean, root: () => HTMLElement | null, onClose: () => void) {
  useEffect(() => {
    if (!on) return undefined;
    let start: { x: number; y: number; at: number } | null = null;
    // Sheets over the player (device picker, ⋯ menu), the visualizer, inputs and
    // a scrolled lyrics pane own their touches; only the player itself drags.
    const ownsTouch = (target: Element) => { const sc = target.closest('.fs-lyrics, .viz, .ctxmenu, .devicemenu, .rightpanel, input'); return !!sc && (sc.scrollTop > 0 || !sc.classList.contains('fs-lyrics')); };
    const down = (e: TouchEvent) => {
      const at = e.touches[0];
      start = !at || !root() || e.touches.length !== 1 || ownsTouch(e.target as Element) ? null : { x: at.clientX, y: at.clientY, at: Date.now() };
    };
    const move = (e: TouchEvent) => {
      const el = root(), at = e.touches[0];
      if (!start || !el || !at) return;
      const dy = at.clientY - start.y;
      if (dy > 0 && Math.abs(at.clientX - start.x) < dy) { el.style.transform = `translateY(${dy}px)`; el.style.transition = 'none'; }
    };
    const up = (e: TouchEvent) => {
      const el = root();
      if (!start || !el) return;
      const at = e.changedTouches[0], dy = at ? at.clientY - start.y : 0, fast = Date.now() - start.at < 300;
      el.style.transition = 'transform .25s cubic-bezier(.2,.7,.2,1)';
      if (dy > 140 || (fast && dy > 60)) { el.style.transform = 'translateY(100%)'; setTimeout(onClose, 200); } else el.style.transform = '';
      start = null;
    };
    window.addEventListener('touchstart', down, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', up, { passive: true });
    return () => { window.removeEventListener('touchstart', down); window.removeEventListener('touchmove', move); window.removeEventListener('touchend', up); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Spotify's full-screen player: blurred cover behind, tabs up top (Album /
 * Lyrics / Visualizer), the track and transport along the bottom. On the
 * phone the same markup is the now-playing sheet.
 */
export function FullScreen() {
  const phone = isMobile.use();
  // Phone: the mini bar always opens on the album view (Spotify); lyrics and
  // the visualizer are a tap away. Desktop remembers the last tab.
  const [tab, setTab] = useState<Tab>(() => (isMobile.get() ? 'album' : kept.read<Tab>(TAB_KEY, 'album')));
  useEffect(() => { kept.write(TAB_KEY, tab); }, [tab]);
  // Phone: the ⋯ up top opens the track's menu as a bottom sheet (the track
  // row's menu: header, playlist, queue, like, artist, album, radio, share).
  const [more, setMore] = useState(false);
  const [vizAt, setVizAt] = useState<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const shut = () => fullScreen.set(false);
  // Phone: slide the page down before it unmounts (the desktop closes at once).
  const close = () => slideOut(rootRef.current, shut);
  const sheet = () => document.querySelector('.ctxmenu-fixed');
  const closeMore = () => slideOut(sheet(), () => setMore(false));
  const closeVizMenu = () => slideOut(sheet(), () => setVizAt(null));
  useSwipeDown(phone, () => rootRef.current, shut);

  // Visualizer settings (style, colours) behind the tab's ⋯ menu. They live
  // in the account's prefs, so a change here shows up on every signed-in
  // client and survives a fresh machine.
  const saved = prefs.use((p) => p.viz) as Partial<VizSettings> | undefined;
  const viz: VizSettings = { ...DEFAULT_VIZ, ...saved };
  const setViz = (patch: Partial<VizSettings>) => void updatePrefs({ viz: { ...viz, ...patch } }).catch(() => {});
  const openVizMenu = (e: MouseEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); setVizAt({ x: r.left - 8, y: r.bottom + 8 }); };

  const track = session.use((s) => s?.current?.track ?? null);
  const playing = session.use((s) => !!s?.playing);
  const repeat = session.use((s) => s?.repeat ?? 'off');
  const liked = useLiked(track?.id);
  const quality = useQuality();
  const from = usePlayingFrom(); // { kind, name }, always both lines
  const menu = useNowPlayingMenu(track, leaveFullScreenTo, close);
  // The big cover paints from the small copy the lists already fetched (it is
  // in the cache), while the full-size one (640 on the phone: 3x of the 24pt
  // gutter width, 1280 on the desktop) downloads behind it and swaps in.
  const { src: art, bg: artBg, key: artKey } = useSteadyArt(artUrl(track?.art, 320), artUrl(track?.art, phone ? 640 : 1280));
  // Phone: Spotify's now-playing is a gradient of the cover's colour (no
  // blur) with "PLAYING FROM PLAYLIST / name" up top. Both read here; the
  // desktop CSS ignores them.
  const [np, setNp] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!art) { setNp(null); return undefined; }
    void vibrantColor(art).then((rgb) => { if (alive) setNp(rgb ? `rgb(${rgb.join(',')})` : null); });
    return () => { alive = false; };
  }, [art]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') fullScreen.set(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (k: Tab) => {
    // The sound is routed through the analyser on the tap itself: a browser only lets that start from a gesture.
    if (k === 'viz' && isOutput()) audioTap();
    setTab(k);
  };
  const names = track?.artists.some((a) => a.name);

  return (
    <div ref={rootRef} className={`fs fs-tab-${tab} ${more || vizAt ? 'sheet' : ''}`} style={np ? ({ '--np': np } as CSSProperties) : undefined}>
      <CrossfadeBg src={artBg} dim={tab === 'viz'} />
      <div className="fs-top">
        {/* Phone: on the lyrics page the chevron goes back to the cover, like Spotify's. */}
        <button className="fs-chevron" onClick={phone && tab === 'lyrics' ? () => setTab('album') : close} title={t('Close')} aria-label={t('Close')}>
          <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M2.793 8.043a1 1 0 0 1 1.414 0L12 15.836l7.793-7.793a1 1 0 1 1 1.414 1.414L12 18.664 2.793 9.457a1 1 0 0 1 0-1.414z" /></svg>
        </button>
        <div className="fs-from">
          {phone && tab === 'lyrics'
            ? <span className="fs-from-phone"><b>{track?.title || ''}</b><small className="fs-from-artist">{track ? track.artists.map((a) => a.name).join(', ') || track.albumArtist.name : ''}</small></span>
            : <span className="fs-from-phone"><small>{from.kind}</small><b>{from.name}</b></span>}
        </div>
        <div className="fs-tabs">
          {TABS.map(([k, label, icon]) => (
            <span key={k} className={`fs-tab ${tab === k ? 'on' : ''}`}>
              {/* Visualizer: a second click on the active icon (or right-click) opens its settings. */}
              <button
                onClick={(e) => { if (k === 'viz' && tab === 'viz') openVizMenu(e); else pick(k); }}
                onContextMenu={k === 'viz' ? (e) => { e.preventDefault(); openVizMenu(e); } : undefined}
                title={k === 'viz' && tab === 'viz' ? t('Visualizer settings') : label()} aria-label={label()} aria-pressed={tab === k}
              >{icon}</button>
            </span>
          ))}
          {vizAt && <ContextMenu x={vizAt.x} y={vizAt.y} items={vizMenu(viz, setViz, phone)} onClose={closeVizMenu} header={phone ? { icon: <VizGlyph />, title: t('Visualizer'), sub: t('Style, colours and smoothing') } : null} />}
          <span className="fs-divider" aria-hidden="true" />
        </div>
        {phone ? (
          <button className="fs-more" onClick={() => setMore(true)} title={t('More options')} aria-label={t('More options')} disabled={!menu.items.length}>{Dots}</button>
        ) : (
          /* Arrows pointing IN (collapse), the mirror of the footer's expand glyph. */
          <button className="fs-close" onClick={shut} title={t('Exit now playing view')}>
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14.5 1.5 9.5 6.5M9.5 2.75V6.5h3.75M1.5 14.5l5-5M6.5 13.25V9.5H2.75" />
            </svg>
          </button>
        )}
        {more && <ContextMenu x={0} y={window.innerHeight} items={menu.items} onClose={closeMore} header={menu.header} />}
      </div>

      <div className="fs-stage">
        {tab === 'album' && (art ? <img key={artKey} className="fs-art fade-in" src={art} alt="" /> : <div className="fs-art ph" />)}
        {tab === 'viz' && <Visualizer settings={viz} />}
        {/* Phone, visualizer: a cue while paused, and the cover behind any sheet (the CSS shows it). */}
        {phone && tab === 'viz' && !playing && <div className="fs-viz-hint">{t('Play to start the visualizer')}</div>}
        {phone && tab === 'viz' && art && <img className="fs-art fs-art-behind" src={art} alt="" />}
        {tab === 'lyrics' && <div className="fs-lyrics"><Lyrics /></div>}
      </div>

      <div className="fs-bottom">
        {/* Progress across the top of the block, above the album thumb and the controls. */}
        <FsSeek />
        <div className="fs-meta">
          {art && <img className="fs-thumb" src={art} alt="" />}
          <div style={{ minWidth: 0 }}>
            {phone
              ? <Marquee className="fs-title" text={track?.title || t('Nothing playing')} />
              : <div className="fs-title">{track?.title || t('Nothing playing')}</div>}
            <div className="fs-artist">
              {track && (names
                ? <ArtistLinks artists={track.artists} onOpen={leaveFullScreen} className="linkish" />
                : track.albumArtist.id
                  ? <span className="linkish" role="button" tabIndex={0} onClick={() => leaveFullScreenTo(to.artist(track.albumArtist.id))}>{track.albumArtist.name}</span>
                  : track.albumArtist.name)}
            </div>
            <QualityBadge quality={quality} />
          </div>
          {track && (
            <button className={`fs-like ${liked ? 'on' : ''}`} onClick={() => void toggleLike(track)} title={liked ? t('Remove from Liked Songs') : t('Save to Liked Songs')}>
              <Heart on={liked} size={20} />
            </button>
          )}
        </div>
        <div className="fs-controls">
          <ShuffleButton size={18} />
          <button onClick={() => ask(intents.previous())} title={t('Previous')}><PreviousGlyph size={20} /></button>
          <button className="fs-play" onClick={togglePlay} title={playing ? t('Pause') : t('Play')}>{playing ? <PauseGlyph size={26} /> : <PlayGlyph size={26} />}</button>
          <button onClick={() => ask(intents.next())} title={t('Next')}><NextGlyph size={20} /></button>
          <button className={`ctl-mode ${repeat !== 'off' ? 'on' : ''}`} onClick={cycleRepeat} title={t('Repeat')}><svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor"><path d="M0 4.75A3.75 3.75 0 0 1 3.75 1h8.5A3.75 3.75 0 0 1 16 4.75v5a3.75 3.75 0 0 1-3.75 3.75H9.81l1.018 1.018a.75.75 0 1 1-1.06 1.06L6.939 12.75l2.829-2.828a.75.75 0 1 1 1.06 1.06L9.811 12h2.439a2.25 2.25 0 0 0 2.25-2.25v-5a2.25 2.25 0 0 0-2.25-2.25h-8.5A2.25 2.25 0 0 0 1.5 4.75v5A2.25 2.25 0 0 0 3.75 12H5v1.5H3.75A3.75 3.75 0 0 1 0 9.75v-5z" /></svg></button>
        </div>
        {/* Bottom-right: the speaker picker with the device it is on as green text, and the volume. */}
        <div className="fs-output">
          <DevicePicker showName />
          <FsVolume />
        </div>
        {/* Phone-only bottom row (Spotify: devices bottom-left, share / queue
            bottom-right; Slopify adds lyrics beside them). */}
        {phone && (
          <div className="fs-phone-row">
            <div className="fs-phone-device">
              <DevicePicker showName />
            </div>
            <button className={tab === 'lyrics' ? 'on' : ''} onClick={() => setTab(tab === 'lyrics' ? 'album' : 'lyrics')} title={t('Lyrics')} aria-label={t('Lyrics')}><LyricsGlyph /></button>
            <button onClick={() => { close(); panel.set('queue'); }} title={t('Queue')} aria-label={t('Queue')}>{QueueLines}</button>
          </div>
        )}
      </div>
    </div>
  );
}
