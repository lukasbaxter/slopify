// The seek bar with its two time labels. It reads the playhead itself, so
// only this re-renders as the song moves.
import { type CSSProperties, useRef, useState } from 'react';
import { clock } from '../../lib/format.ts';
import { seekHover, usePlayhead, useSmoothSeek } from '../../player/clock.ts';
import { seekTo } from '../../player/output.ts';
import { intents, isOutput, session } from '../../state/session.ts';

export function SeekBar({ className = 'player-seek' }: { className?: string }) {
  const has = session.use((s) => !!s?.current);
  const duration = session.use((s) => s?.current?.track.durationMs ?? 0);
  const position = usePlayhead();
  // While dragging, the bar follows the thumb locally and commits ONE seek on
  // release. Committing on every change event fired a seek per pixel of drag,
  // which thrashed the output and made scrubbing unusable.
  const [scrub, setScrub] = useState<number | null>(null);
  // Counts the drags, so a late answer to an old seek does not let go of a newer drag,
  // and one release (pointer up, then blur) asks only once.
  const sent = useRef(0);
  const dropped = useRef(-1);
  const ref = useRef<HTMLInputElement>(null);
  useSmoothSeek(ref, duration, scrub !== null);

  const shown = scrub ?? position;
  const max = Math.max(1, duration);
  const pct = duration > 0 ? (shown / duration) * 100 : 0;

  const commit = () => {
    if (scrub === null || sent.current === dropped.current) return;
    dropped.current = sent.current + 1;
    const mine = ++sent.current;
    const release = () => { if (sent.current === mine) setScrub(null); };
    const asked = intents.seek(scrub);
    if (isOutput()) {
      // Our own sound moves at once; the session hears about it after.
      seekTo(scrub);
      release();
      asked.catch(() => {});
    } else {
      // The sound is elsewhere: the thumb stays where it was dropped until the session has moved.
      asked.then(release, release);
    }
  };

  return (
    <div className={className}>
      <span className="t">{clock(shown)}</span>
      <input
        ref={ref}
        type="range"
        min="0"
        step="any"
        max={max}
        value={Math.min(shown, max)}
        onChange={(e) => { sent.current++; setScrub(Number(e.target.value)); }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        disabled={!has || !duration}
        style={{ '--pct': `${pct}%` } as CSSProperties}
        {...seekHover}
      />
      <span className="t">{clock(duration)}</span>
    </div>
  );
}
