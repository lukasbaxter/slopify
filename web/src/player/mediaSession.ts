// The browser's Media Session: what the lock screen, the keyboard's media
// keys and a headset's buttons show and do. It follows the session, and its
// buttons ask the session like the ones on screen.
import { artUrl } from '../api/client.ts';
import { t } from '../lib/i18n.ts';
import { intents, session } from '../state/session.ts';
import { currentPosition, seekTo } from './output.ts';

const ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'] as const;
const quiet = (wish: Promise<unknown>) => void wish.catch(() => {});

export function startMediaSession(): () => void {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  if (!ms) return () => {};
  const on = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
    try { ms.setActionHandler(action, fn); } catch { /* action unsupported */ }
  };

  // Lock-screen play and pause ask for a state, not a toggle: once the screen
  // and the sound disagree, a toggle sends each tap the wrong way.
  on('play', () => quiet(intents.resume()));
  on('pause', () => quiet(intents.pause()));
  on('previoustrack', () => quiet(intents.previous()));
  on('nexttrack', () => quiet(intents.next()));
  on('seekto', (d) => {
    if (typeof d.seekTime !== 'number') return;
    seekTo(d.seekTime * 1000);
    quiet(intents.seek(d.seekTime * 1000));
  });

  let shown: string | null = null;
  const follow = () => {
    const s = session.get();
    const track = s?.current?.track;
    if (!s || !track) {
      shown = null;
      try { ms.metadata = null; ms.playbackState = 'none'; } catch { /* unsupported */ }
      return;
    }
    if (s.current!.id !== shown) {
      shown = s.current!.id;
      const art = artUrl(track.art, 640);
      try {
        ms.metadata = new MediaMetadata({
          title: track.title || t('Unknown title'),
          artist: track.artists.map((a) => a.name).join(', '),
          album: track.album.title,
          artwork: art ? [{ src: art, sizes: '640x640', type: 'image/jpeg' }] : [],
        });
      } catch { /* MediaMetadata unsupported */ }
    }
    try { ms.playbackState = s.playing ? 'playing' : 'paused'; } catch { /* unsupported */ }
    const duration = track.durationMs / 1000;
    if (duration > 0 && typeof ms.setPositionState === 'function') {
      try { ms.setPositionState({ duration, playbackRate: 1, position: Math.min(Math.max(0, currentPosition() / 1000), duration) }); } catch { /* invalid state */ }
    }
  };
  follow();
  const stop = session.subscribe(follow);

  return () => {
    stop();
    for (const a of ACTIONS) on(a, null);
    try { ms.metadata = null; ms.playbackState = 'none'; } catch { /* unsupported */ }
  };
}
