import { useEffect, useState } from 'react';
import { onEachFrame } from '../../player/clock.ts';
import { currentPosition } from '../../player/output.ts';
import type { Line } from './useLyrics.ts';

// Nudge the playhead forward slightly when choosing the active line. Human
// perception is asymmetric here: a lyric arriving a hair early reads as in
// time, while the same error late reads as lagging.
const LEAD_MS = 250;

/** The line being sung at a position: the last one whose time has come. -1 before the first. */
export function lineAt(lines: readonly Line[] | null, positionMs: number): number {
  if (!lines) return -1;
  const at = positionMs + LEAD_MS;
  let found = -1;
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]!.startMs;
    if (start != null && at >= start) found = i;
  }
  return found;
}

/**
 * The active line, picked from the live playhead on every frame, not from a
 * display tick: every device (and every mirror of the same session, which
 * reads the same server-stamped position) changes line at the same moment.
 * Re-renders only when the line changes.
 */
export function useActiveLine(lines: readonly Line[] | null): number {
  const [active, setActive] = useState(() => lineAt(lines, currentPosition()));
  useEffect(() => {
    setActive(lineAt(lines, currentPosition()));
    if (!lines) return undefined;
    return onEachFrame((positionMs) => setActive(lineAt(lines, positionMs)));
  }, [lines]);
  return active;
}
