// The pieces of the full-screen player that stand on their own: the cover and
// the blurred background behind it, the seek bar, the volume.
import { type CSSProperties, type KeyboardEvent, type PointerEvent, type TouchEvent, useEffect, useRef, useState } from 'react';
import { clock } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { seekHover, usePlayhead, useSmoothSeek } from '../../player/clock.ts';
import { currentPosition, seekTo } from '../../player/output.ts';
import { intents, isOutput, session } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { VolumeGlyph } from '../controls/icons.tsx';
import { useVolume } from '../controls/useVolume.ts';

export interface SteadyArt { src: string | null; bg: string | null; key: string | null }
const NO_ART: SteadyArt = { src: null, bg: null, key: null };

// The now-playing art across a song change: the old song's art stays up
// until the new one has loaded and decoded, so the cover and the blurred
// background never go blank for a moment. `key` changes once per song, not at
// the lo->hi swap, so the fade-in runs once.
export function useSteadyArt(lo: string | null, hi: string | null): SteadyArt {
  // Opening the player: nothing to hold, so the cover paints at once.
  const [art, setArt] = useState<SteadyArt>(() => (hi ? { src: lo || hi, bg: lo || hi, key: hi } : NO_ART));
  useEffect(() => {
    if (!hi) { setArt(NO_ART); return undefined; }
    let alive = true;
    const load = (url: string) => { const img = new Image(); img.src = url; return img.decode().then(() => url); };
    const first = lo || hi;
    void load(first).catch(() => (first === hi ? null : load(hi).catch(() => null))).then((url) => {
      if (!alive) return;
      setArt({ src: url || hi, bg: url || hi, key: hi });
      if (url && url !== hi) load(hi).then(() => { if (alive) setArt((a) => (a.key === hi ? { ...a, src: hi } : a)); }).catch(() => {});
    });
    return () => { alive = false; };
  }, [lo, hi]);
  return art;
}

// The blurred cover behind the player: a new song's fades in over the old
// one, which is dropped once the fade has run.
export function CrossfadeBg({ src, dim }: { src: string | null; dim: boolean }) {
  const [layers, setLayers] = useState<string[]>(() => (src ? [src] : []));
  useEffect(() => { setLayers((l) => (!src ? [] : l[l.length - 1] === src ? l : [...l.slice(-1), src])); }, [src]);
  return (
    <>
      {layers.map((s, i) => (
        <div
          key={s} className={`fs-bg ${dim ? 'dim' : ''} ${i ? 'fade-in' : ''}`} style={{ backgroundImage: `url("${s}")` }}
          onAnimationEnd={() => setLayers((l) => l.slice(l.indexOf(s)))}
        />
      ))}
    </>
  );
}

/** Progress across the top of the bottom block. The phone counts down on the right. */
export function FsSeek() {
  const phone = isMobile.use();
  const duration = session.use((s) => s?.current?.track.durationMs ?? 0);
  const position = usePlayhead();
  // Scrubbing: while the finger is on the seek bar the thumb follows it, not
  // the playhead of a song that is sounding on another device (that made the
  // thumb snap back every tick). The seek is sent on release; the local value
  // is held until the position has caught up.
  const [scrub, setScrub] = useState<number | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dragging = useRef(false);
  const drags = useRef(0);
  const ref = useRef<HTMLInputElement>(null);
  useSmoothSeek(ref, duration, scrub !== null);

  const start = () => {
    clearTimeout(hold.current);
    dragging.current = true;
    drags.current++;
    setScrub((s) => s ?? Math.min(currentPosition(), duration));
  };
  // Touch: the finger's own x drives the value. iOS's native range drag only
  // sometimes follows a finger that started on the thumb (it lit up, the
  // thumb stayed), so the position is taken from the touch itself and the
  // seek uses the last touched value, never the input's possibly stale one.
  const touched = useRef<number | null>(null);
  const touchMove = (e: TouchEvent<HTMLInputElement>) => {
    const at = e.touches[0] ?? e.changedTouches[0];
    const r = e.currentTarget.getBoundingClientRect();
    if (!at || !(r.width > 0)) return;
    touched.current = Math.max(0, Math.min(duration, ((at.clientX - r.left) / r.width) * duration));
    setScrub(touched.current);
  };
  // A release ends the drag once, however many events report it (pointer up, then touch end).
  const end = (e: PointerEvent<HTMLInputElement> | TouchEvent<HTMLInputElement> | KeyboardEvent<HTMLInputElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    const to = touched.current ?? Number(e.currentTarget.value);
    touched.current = null;
    setScrub(to);
    const mine = drags.current;
    const release = () => { if (drags.current === mine && !dragging.current) setScrub(null); };
    const asked = intents.seek(to);
    if (isOutput()) {
      seekTo(to);
      asked.catch(() => {});
      hold.current = setTimeout(release, 250);
    } else asked.then(release, release);
  };

  const shown = scrub ?? position;
  return (
    <div className="fs-seek">
      <span>{clock(shown)}</span>
      <input
        ref={ref} type="range" min="0" step="any" max={Math.max(1, duration)} value={Math.min(shown, duration)}
        onChange={(e) => setScrub(Number(e.target.value))}
        onPointerDown={start} onTouchStart={(e) => { start(); touchMove(e); }} onTouchMove={touchMove} onKeyDown={(e) => { if (/^(Arrow|Home|End|Page)/.test(e.key)) start(); }}
        onPointerUp={end} onTouchEnd={end} onKeyUp={end}
        style={{ '--pct': `${duration ? (shown / duration) * 100 : 0}%` } as CSSProperties}
        {...seekHover}
      />
      <span>{phone ? `-${clock(Math.max(0, duration - shown))}` : clock(duration)}</span>
    </div>
  );
}

/** The volume, beside the device picker: this device's, or the network speaker's the music is on. */
export function FsVolume() {
  const { level, set } = useVolume();
  return (
    <div className="fs-volume" title={t('Volume {n}%', { n: level })}>
      <button onClick={() => set(level > 0 ? 0 : 60)} title={level > 0 ? t('Mute') : t('Unmute')}>
        <VolumeGlyph level={level} />
      </button>
      <input
        type="range" min="0" max="100" value={level}
        onChange={(e) => set(Number(e.target.value))}
        style={{ '--pct': `${level}%` } as CSSProperties}
      />
    </div>
  );
}
