import { useEffect, useMemo, useState } from 'react';
import { ApiError, call, routes } from '../../api/client.ts';
import { dotTimes } from './dots.ts';
import type { Word } from './karaoke.ts';

/**
 * One line as the lyrics view shows it. `gap`: put in for a break in the singing, drawn as three dots.
 * `words` and `endMs`: the line is timed word by word, and fills in as it is sung.
 * `dots`: when each of a break's dots lights.
 */
export interface Line { text: string; startMs: number | null; gap?: boolean; dots?: [number, number, number]; endMs?: number; words?: Word[] }
export type LyricsState = 'idle' | 'loading' | 'ok' | 'none';

// Phone lyrics never show empty lines (Spotify): blanks are dropped, and a
// synced gap becomes a "♪" line so an instrumental break still has something
// to follow. A gap counts when it is over 5s AND well over the song's usual
// line spacing (2.5x the median), so slow songs do not fill up with notes.
// A line that says when it ends (timed word by word, or the lyrics mark its
// end) is exact about it: the break starts there, when 5s or more follow
// before the next line, or 10s before the end of the song (`durationMs`).
const GAP = 5000;
/** When the line is over, if that is known and it is before the next thing (`before`). */
const over = (l: Line, before: number): number | null => (l.startMs != null && l.endMs != null && l.endMs > l.startMs && l.endMs < before ? l.endMs : null);
export function phoneLines(lines: Line[], durationMs?: number, bars?: readonly number[]): Line[] {
  const kept = lines.filter((l) => l.text.trim());
  const synced = kept.some((l) => l.startMs != null);
  if (!synced) return kept;
  const spacings = kept
    .slice(1)
    .map((l, i) => (l.startMs ?? NaN) - (kept[i]!.startMs ?? NaN))
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b);
  const median = spacings.length ? spacings[Math.floor(spacings.length / 2)]! : GAP;
  const threshold = Math.max(GAP, 2.5 * median);
  const out: Line[] = [];
  const gap = (from: number, to: number) => out.push({ text: '♪', startMs: from, gap: true, dots: dotTimes(from, to, bars) });
  const first = kept[0]?.startMs;
  if (first != null && first > threshold) gap(0, first);
  kept.forEach((l, i) => {
    out.push(l);
    const next = kept[i + 1];
    if (!next) {
      const end = durationMs ? over(l, durationMs) : null;
      if (end != null && durationMs! - end >= 2 * GAP) gap(end, durationMs!);
      return;
    }
    if (l.startMs == null || next.startMs == null) return;
    const end = over(l, next.startMs);
    if (end != null) {
      if (next.startMs - end >= GAP) gap(end, next.startMs);
    } else if (next.startMs - l.startMs > threshold) {
      gap(l.startMs + Math.min(GAP, (next.startMs - l.startMs) / 2), next.startMs);
    }
  });
  return out;
}

/** A song's lyrics, loaded when the song changes. `phone`: without blank lines, with dots for the breaks. */
export function useLyrics(trackId: string | null, phone: boolean, durationMs?: number): { state: LyricsState; lines: Line[] | null } {
  const [got, setGot] = useState<{ state: LyricsState; lines: Line[] | null; bars?: number[] }>({ state: 'idle', lines: null });

  useEffect(() => {
    if (!trackId) { setGot({ state: 'idle', lines: null }); return undefined; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setGot((g) => ({ ...g, state: 'loading' }));
    const none = () => setGot({ state: 'none', lines: null });
    // A failed ask (timeout, no connection) is not "no lyrics": asked again,
    // 2 s, 4 s, 8 s later. Only the server saying it has none ends it at once.
    const ask = (tries: number) => call(routes.lyrics, { params: { id: trackId } })
      .then((l) => {
        if (cancelled) return;
        // Timed word by word when the server has that; not for someone who asked for less motion.
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const lines: Line[] = l.timing && !calm
          ? l.timing.lines.map(({ text, startMs, endMs, words }) => ({ text, startMs, endMs, words }))
          : l.lines.map(({ text, startMs }) => ({ text, startMs }));
        setGot(lines.length ? { state: 'ok', lines, bars: l.timing?.bars } : { state: 'none', lines: null });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) none();
        else if (tries < 3) timer = setTimeout(() => ask(tries + 1), 2000 * 2 ** tries);
        else none();
      });
    void ask(0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [trackId]);

  const lines = useMemo(() => (got.lines && phone ? phoneLines(got.lines, durationMs, got.bars) : got.lines), [got.lines, got.bars, phone, durationMs]);
  return { state: got.state, lines };
}
