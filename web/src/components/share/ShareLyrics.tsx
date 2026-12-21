// The lyrics beside a shared song. Timed lyrics follow the music and a click
// on a line goes there; lyrics without times are plain text.
import { useEffect, useRef, useState } from 'react';
import type { Answer, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';

export type Lyrics = Answer<typeof routes.publicShareLyrics>;

export function ShareLyrics({ lyrics, atMs, onSeek, onClose }: { lyrics: Lyrics; atMs: number; onSeek: (ms: number) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The visitor scrolled the lines themselves: stop following until they ask to jump back.
  const [manual, setManual] = useState(false);
  const synced = lyrics.kind === 'synced';
  const active = synced ? lyrics.lines.reduce((n, line, i) => (line.startMs !== null && line.startMs <= atMs ? i : n), -1) : -1;

  useEffect(() => {
    if (active < 0 || manual) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current?.children[active]?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  }, [active, manual]);

  const byHand = () => setManual(true);
  return (
    <section className="share-lyrics">
      <header className="share-lyrics-head"><h2>{t('Lyrics')}</h2><button onClick={onClose} aria-label={t('Close lyrics')}>{t('Close')}</button></header>
      <div className="share-lyric-lines" ref={box} onWheel={byHand} onTouchMove={byHand}>
        {synced
          ? lyrics.lines.map((line, i) => (
            <button key={i} className={i === active ? 'current' : i < active ? 'past' : ''} onClick={() => { if (line.startMs !== null) onSeek(line.startMs); }}>{line.text}</button>
          ))
          : lyrics.lines.map((line) => line.text).join('\n')}
      </div>
      {synced && manual && active >= 0 && <button onClick={() => setManual(false)}>{t('Jump to current line')}</button>}
    </section>
  );
}
