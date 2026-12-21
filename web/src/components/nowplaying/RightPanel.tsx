import { useEffect, useRef } from 'react';
import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { session } from '../../state/session.ts';
import { isMobile, panel } from '../../state/ui.ts';
import { slideOut } from '../controls/DevicePicker.tsx';
import { Lyrics } from './Lyrics.tsx';
import { NowPlayingCard } from './NowPlayingCard.tsx';
import { Queue } from './Queue.tsx';
import { playingFrom } from './useQueue.ts';

const Close = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">
    <path d="M2.47 2.47a.75.75 0 0 1 1.06 0L8 6.94l4.47-4.47a.75.75 0 1 1 1.06 1.06L9.06 8l4.47 4.47a.75.75 0 1 1-1.06 1.06L8 9.06l-4.47 4.47a.75.75 0 0 1-1.06-1.06L6.94 8 2.47 3.53a.75.75 0 0 1 0-1.06z" />
  </svg>
);

// Phone: the queue page closes with a chevron-down, like Spotify's.
const ChevronDown = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
    <path d="M2.793 8.043a1 1 0 0 1 1.414 0L12 15.836l7.793-7.793a1 1 0 1 1 1.414 1.414L12 18.664 2.793 9.457a1 1 0 0 1 0-1.414z" />
  </svg>
);

// Phone queue: a swipe down from the header, or from the list while it is
// scrolled to the top, closes it; the sheet follows the finger like now playing.
function useSwipeDown(el: () => HTMLElement | null, on: boolean, onClose: () => void) {
  useEffect(() => {
    const root = el();
    if (!on || !root) return undefined;
    let start: { x: number; y: number; at: number } | null = null;
    const down = (e: TouchEvent) => {
      const tc = e.touches[0];
      const target = e.target as Element;
      start = null;
      if (!tc || e.touches.length !== 1 || target.closest('.qrow-handle, .ctxmenu')) return;
      const body = root.querySelector('.panel-body');
      if (!target.closest('.panel-header') && body && body.scrollTop > 0) return;
      start = { x: tc.clientX, y: tc.clientY, at: Date.now() };
    };
    const move = (e: TouchEvent) => {
      const tc = e.touches[0];
      if (!start || !tc) return;
      if (root.querySelector('.qrow.lifted')) { start = null; root.style.transform = ''; return; }
      const dy = tc.clientY - start.y;
      if (dy > 0 && Math.abs(tc.clientX - start.x) < dy) { root.style.transform = `translateY(${dy}px)`; root.style.transition = 'none'; }
    };
    const up = (e: TouchEvent) => {
      if (!start) return;
      const tc = e.changedTouches[0];
      const dy = tc ? tc.clientY - start.y : 0;
      const fast = Date.now() - start.at < 300;
      root.style.transition = 'transform .25s cubic-bezier(.2,.7,.2,1)';
      if (dy > 140 || (fast && dy > 60)) { root.style.transform = 'translateY(100%)'; setTimeout(onClose, 200); }
      else root.style.transform = '';
      start = null;
    };
    root.addEventListener('touchstart', down, { passive: true });
    root.addEventListener('touchmove', move, { passive: true });
    root.addEventListener('touchend', up, { passive: true });
    return () => { root.removeEventListener('touchstart', down); root.removeEventListener('touchmove', move); root.removeEventListener('touchend', up); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function RightPanel() {
  const mode = panel.use();
  const phone = isMobile.use();
  const context = session.use((s) => s?.context ?? null);
  const art = session.use((s) => s?.current?.track.art ?? null);
  const rootRef = useRef<HTMLElement>(null);
  const close = () => slideOut(rootRef.current, () => panel.set(null));
  useSwipeDown(() => rootRef.current, phone && mode === 'queue', () => panel.set(null));
  if (!mode) return null;

  const titles = { playing: t('Now playing'), queue: t('Queue'), lyrics: t('Lyrics') };
  const from = playingFrom(context);
  // Lyrics sit on the blurred cover, like the now-playing view does.
  const bg = mode === 'lyrics' ? artUrl(art, 640) : null;
  return (
    <aside ref={rootRef} className={`rightpanel ${bg ? 'with-bg' : ''}`}>
      {bg && <div className="panel-bg" style={{ backgroundImage: `url("${bg}")` }} />}
      <div className="panel-header">
        <button className="icon-btn" onClick={close} title={t('Close panel')}>{phone ? <ChevronDown /> : <Close />}</button>
        {phone && mode === 'queue'
          ? <span className="title"><small>{from.kind}</small>{from.name}</span>
          : <span className="title">{titles[mode]}</span>}
      </div>
      {mode !== 'playing' && (
        <div className="tabs" style={{ gridRow: 'auto' }}>
          <button className={mode === 'queue' ? 'on' : ''} onClick={() => panel.set('queue')}>{t('Queue')}</button>
          <button className={mode === 'lyrics' ? 'on' : ''} onClick={() => panel.set('lyrics')}>{t('Lyrics')}</button>
        </div>
      )}
      <div className="panel-body">
        {mode === 'playing' && <NowPlayingCard />}
        {mode === 'queue' && <Queue />}
        {mode === 'lyrics' && <Lyrics />}
      </div>
    </aside>
  );
}
