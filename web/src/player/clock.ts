// The playhead, for the things that show it. The real position is read from
// the output (this device's own sound, or the session's clock when the sound
// is elsewhere); nothing here keeps a copy of it in a store, so the app does
// not re-render as a song plays.
import { type MouseEvent, type RefObject, useEffect, useState } from 'react';
import { session } from '../state/session.ts';
import { currentPosition, local } from './output.ts';

/**
 * The playhead in ms for things that DISPLAY it (time labels): a value that
 * moves every `every` ms while playing, re-rendering only the component that
 * asked.
 */
export function usePlayhead(every = 250): number {
  const [pos, setPos] = useState(currentPosition);
  const playing = session.use((s) => !!s?.playing);
  const entry = session.use((s) => s?.current?.id ?? null);
  // A seek or a pause from anywhere moves the session's own mark.
  const mark = session.use((s) => `${s?.positionMs ?? 0}@${s?.at ?? 0}`);
  const loaded = local.use((l) => l.entryId);
  useEffect(() => {
    setPos(currentPosition());
    if (!playing) return undefined;
    const timer = setInterval(() => setPos(currentPosition()), every);
    return () => clearInterval(timer);
  }, [playing, entry, mark, loaded, every]);
  return pos;
}

/** Calls `fn` with the position (ms) on every frame while a song plays. */
export function onEachFrame(fn: (positionMs: number) => void): () => void {
  let raf = requestAnimationFrame(function frame() {
    fn(currentPosition());
    raf = requestAnimationFrame(frame);
  });
  return () => cancelAnimationFrame(raf);
}

/**
 * The seek bar itself, moved on every frame while a song plays: its fill and
 * thumb are set straight on the element, so the bar glides instead of
 * stepping and nothing re-renders for it. `held`: someone is dragging it;
 * React's own value stands then, as it does while nothing plays.
 */
export function useSmoothSeek(ref: RefObject<HTMLInputElement | null>, durationMs: number, held: boolean) {
  const playing = session.use((s) => !!s?.playing);
  const entry = session.use((s) => s?.current?.id ?? null);
  useEffect(() => {
    const el = ref.current;
    if (!el || held || !playing || !(durationMs > 0)) return undefined;
    return onEachFrame((now) => {
      const pos = Math.max(0, Math.min(now, durationMs));
      el.style.setProperty('--pct', `${(pos / durationMs) * 100}%`);
      el.value = String(pos);
    });
  }, [ref, playing, durationMs, held, entry]);
}

// Hovering a seek bar draws a white line from the playhead to the cursor:
// the input gets --hov (cursor fraction) and a class, the CSS paints
// played / hovered / unplayed segments from --pct and --hov.
export const seekHover = {
  onMouseMove: (e: MouseEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    el.style.setProperty('--hov', `${(f * 100).toFixed(2)}%`);
    el.classList.add('hovering');
  },
  onMouseLeave: (e: MouseEvent<HTMLInputElement>) => {
    e.currentTarget.classList.remove('hovering');
    e.currentTarget.style.removeProperty('--hov');
  },
};
