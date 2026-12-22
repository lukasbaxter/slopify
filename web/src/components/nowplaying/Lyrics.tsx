import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { onEachFrame } from '../../player/clock.ts';
import { currentPosition, seekTo } from '../../player/output.ts';
import { intents, session } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { type Piece, place } from './karaoke.ts';
import { lineAt, useActiveLine } from './useActiveLine.ts';
import { useFill } from './useFill.ts';
import { useLyrics } from './useLyrics.ts';

/** A line's text with each word in an element of its own, so it can be filled in as it is sung. */
function words(text: string, pieces: Piece[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  pieces.forEach((p, i) => {
    if (p.from > at) out.push(text.slice(at, p.from));
    out.push(<span key={i} className="kw">{text.slice(p.from, p.to)}</span>);
    at = p.to;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A break's three dots. Each lights when its time comes and stays lit; nothing else about them moves. */
function LyricDots({ times, stage }: { times: readonly number[]; stage: 'sung' | 'now' | 'upcoming' }) {
  const count = (at: number) => times.filter((at0) => at >= at0).length;
  const [lit, setLit] = useState(() => count(currentPosition()));
  useEffect(() => (stage === 'now' ? onEachFrame((at) => setLit(count(at))) : undefined), [stage, times]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = stage === 'now' ? lit : stage === 'sung' ? times.length : 0;
  return <span className="lyric-dots" aria-label={t('Music')}>{times.map((_, i) => <i key={i} className={i < on ? 'lit' : ''} />)}</span>;
}

/**
 * Lyrics. Sung lines dim to 50%, the active line takes full colour, upcoming
 * lines stay full opacity -- Spotify's actual treatment, which is the opposite
 * of what most clones do.
 *
 * Lyrics timed word by word: the active line fills in from the left as it is
 * sung, sung lines stay lit and upcoming ones are dim.
 */
export function Lyrics() {
  // Follow the session-wide track, so lyrics load and stay in sync even when
  // the sound is on another device.
  const trackId = session.use((s) => s?.current?.track.id ?? null);
  const phone = isMobile.use();
  const durationMs = session.use((s) => s?.current?.track.durationMs ?? undefined);
  const { state, lines } = useLyrics(trackId, phone, durationMs);
  const activeIndex = useActiveLine(state === 'ok' ? lines : null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const box = (within = '.panel-body, .fs-lyrics') => listRef.current?.closest<HTMLElement>(within) ?? null;
  const placed = useMemo(() => (state === 'ok' && lines ? lines.map((l) => (l.words ? place(l.text, l.words) : null)) : null), [state, lines]);
  useFill(listRef, lines, placed);

  // Following stops the moment the user scrolls (wheel / touch), so reading
  // ahead is not yanked back; a Sync button brings the view back to the song.
  const [manual, setManual] = useState(false);
  const follow = () => {
    // Scroll the lyrics' OWN container, not every scrollable ancestor:
    // scrollIntoView also nudged the app shell and slid the footer up.
    const el = activeRef.current; if (!el) return;
    const scroller = el.closest('.panel-body, .fs-lyrics'); if (!scroller) return;
    const er = el.getBoundingClientRect(), br = scroller.getBoundingClientRect();
    scroller.scrollTo({ top: scroller.scrollTop + (er.top - br.top) - br.height / 2 + er.height / 2, behavior: 'smooth' });
  };
  // A new song's lyrics start at the top, always (also when joining mid-song).
  // Following picks up from the next line to light; the one lit as they loaded stays put.
  const toppedFor = useRef<string | null>(null);
  const heldAt = useRef<number | null>(null);
  useEffect(() => {
    if (toppedFor.current !== trackId) return; // the new song's top comes first
    if (heldAt.current !== null) { const h = heldAt.current; heldAt.current = null; if (activeIndex === h) return; }
    if (!manual) follow();
  }, [activeIndex]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setManual(false); }, [trackId]);
  useEffect(() => {
    if (state !== 'ok' || toppedFor.current === trackId) return;
    toppedFor.current = trackId;
    heldAt.current = lineAt(lines, currentPosition());
    const scroller = box();
    if (scroller) scroller.scrollTop = 0;
  }, [state, trackId, lines]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const scroller = box(); if (!scroller) return undefined;
    const stop = () => setManual(true);
    scroller.addEventListener('wheel', stop, { passive: true }); scroller.addEventListener('touchmove', stop, { passive: true });
    return () => { scroller.removeEventListener('wheel', stop); scroller.removeEventListener('touchmove', stop); };
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // The top fade only once there is something above to fade: the list is scrolled down, or
  // the first line is done and a later one is lit. Otherwise it dims the first line.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const scroller = box('.fs-lyrics'); if (!scroller) return undefined;
    const on = () => setScrolled(scroller.scrollTop > 1);
    on();
    scroller.addEventListener('scroll', on, { passive: true });
    return () => scroller.removeEventListener('scroll', on);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const scroller = box('.fs-lyrics'); if (!scroller) return undefined;
    scroller.classList.toggle('fade-top', scrolled || activeIndex > 0);
    return () => scroller.classList.remove('fade-top');
  }, [scrolled, activeIndex, state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state === 'loading') return <p className="placeholder-note">{t('Loading lyrics...')}</p>;
  if (state === 'idle') return <p className="placeholder-note">{t('Play something to see lyrics.')}</p>;
  if (state === 'none' || !lines) {
    return (
      <div className="placeholder-note">
        <p>{t('Looks like we don’t have the lyrics for this song.')}</p>
      </div>
    );
  }

  const synced = lines.some((l) => l.startMs != null);
  const seek = (ms: number) => { seekTo(ms); void intents.seek(ms).catch(() => {}); setManual(false); };

  return (
    <div className={`lyrics ${synced ? 'synced' : 'unsynced'} ${placed?.some(Boolean) ? 'karaoke' : ''}`} ref={listRef}>
      {!synced && (
        <p className="qrow-sub lyrics-unsynced-note">
          {t('These lyrics aren’t synced to the song yet.')}
        </p>
      )}
      {lines.map((l, i) => (
        <button
          key={i}
          ref={i === activeIndex ? activeRef : null}
          className={`lyric-line ${synced && i < activeIndex ? 'sung' : ''} ${i === activeIndex ? 'now' : ''} ${l.gap ? 'gap' : ''}`}
          onClick={() => { if (l.startMs != null) seek(l.startMs); }}
          style={{ cursor: l.startMs != null ? 'pointer' : 'default' }}
        >
          {l.dots ? <LyricDots times={l.dots} stage={i === activeIndex ? 'now' : i < activeIndex ? 'sung' : 'upcoming'} /> : placed?.[i] ? words(l.text, placed[i]) : l.text || '\u00a0'}
        </button>
      ))}
      {manual && synced && (
        <button className="lyrics-sync" onClick={() => { setManual(false); follow(); }}>{t('Sync')}</button>
      )}
    </div>
  );
}
