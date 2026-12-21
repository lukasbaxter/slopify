// The player on a public link: the cover and the song, a transport, the
// queue of what is shared, lyrics when the server has them. The queue lives
// in this page only; nothing here touches anyone's play session.
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { address, type Answer, artUrl, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { type Links, ServiceLinks } from './serviceLinks.tsx';
import { type Lyrics, ShareLyrics } from './ShareLyrics.tsx';

export type Shared = Answer<typeof routes.publicShare>;
type Started = Answer<typeof routes.publicSharePlay>;

const fmt = (n: number) => { if (!Number.isFinite(n)) return '0:00'; n = Math.max(0, Math.floor(n)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
const narrowPanels = () => window.matchMedia('(max-width: 1100px)').matches;
const names = (track: Shared['tracks'][number]) => track.artists.map((a) => a.name).join(', ');

/** The average colour of a picture that has loaded, for the glow behind the player. */
function averageColor(img: HTMLImageElement): string | null {
  try {
    const c = document.createElement('canvas');
    const x = c.getContext('2d', { willReadFrequently: true })!;
    c.width = 12; c.height = 12;
    x.drawImage(img, 0, 0, 12, 12);
    const d = x.getImageData(0, 0, 12, 12).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]!; g += d[i + 1]!; b += d[i + 2]!; n++; }
    return `rgb(${Math.round(r / n)} ${Math.round(g / n)} ${Math.round(b / n)})`;
  } catch {
    return null;
  }
}

export function SharePlayer({ token, share }: { token: string; share: Shared }) {
  const items = share.tracks;
  const audio = useRef<HTMLAudioElement>(null);
  const [idx, setIdx] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [original, setOriginal] = useState(false);
  const [started, setStarted] = useState<Started | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState({ at: 0, length: 0 });
  const [status, setStatus] = useState('');
  const [queueOpen, setQueueOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [tint, setTint] = useState<string | null>(null);

  const track = items[idx]!;
  const cover = artUrl(share.art, 640);
  const hasLyrics = !!lyrics && lyrics.lines.length > 0;

  // What the audio element's events and the keyboard read: the values of now, not of the render they were wired in.
  const now = useRef({ idx, shuffle, repeat, original, hasLyrics });
  now.current = { idx, shuffle, repeat, original, hasLyrics };
  const request = useRef(0);

  const seekTo = (seconds: number) => {
    const el = audio.current;
    if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, Math.min(el.duration, seconds));
  };

  const play = async (i: number) => {
    const el = audio.current;
    if (!el) return;
    const s = now.current;
    const next = s.shuffle && i !== s.idx ? Math.floor(Math.random() * items.length) : (i + items.length) % items.length;
    const song = items[next]!;
    const mine = ++request.current;
    now.current.idx = next;
    setIdx(next);
    setStatus(s.original ? t('Opening original file…') : t('Preparing audio…'));
    let answer: Started;
    try {
      // Pressing play counts as one play of the link and gives the address to stream from.
      answer = await call(routes.publicSharePlay, { params: { token, trackId: song.id } });
    } catch {
      if (mine === request.current) setStatus(t('This track could not be loaded.'));
      return;
    }
    if (mine !== request.current) return;
    setStarted(answer);
    el.src = now.current.original && answer.original ? answer.original : answer.stream;
    setStatus('');
    await el.play().catch(() => {});
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: names(song), album: song.album.title, artwork: cover ? [{ src: cover }] : [] });
      navigator.mediaSession.setActionHandler('play', () => void el.play());
      navigator.mediaSession.setActionHandler('pause', () => el.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => void play(now.current.idx - 1));
      navigator.mediaSession.setActionHandler('nexttrack', () => void play(now.current.idx + 1));
    }
  };

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) el.pause();
    else if (!el.getAttribute('src')) void play(now.current.idx);
    else void el.play().catch(() => {});
  };

  const onEnded = () => {
    const s = now.current;
    if (s.repeat) void play(s.idx);
    else if (s.idx < items.length - 1) void play(s.idx + 1);
    else setPlaying(false);
  };

  const updateTime = () => {
    const el = audio.current;
    if (el) setTime({ at: el.currentTime || 0, length: Number.isFinite(el.duration) ? el.duration : 0 });
  };

  // The untouched file in place of the compressed copy, from where the song is.
  const toggleOriginal = () => {
    const el = audio.current;
    if (!el || !started?.original) return;
    const next = !original;
    const at = el.currentTime, wasPlaying = !el.paused;
    setOriginal(next);
    el.src = next ? started.original : started.stream;
    el.addEventListener('loadedmetadata', () => { seekTo(at); if (wasPlaying) void el.play().catch(() => {}); }, { once: true });
  };

  const download = () => {
    window.location.href = share.kind === 'track'
      ? address(routes.publicShareDownload, { params: { token, trackId: items[0]!.id } })
      : address(routes.publicShareZip, { params: { token } });
  };

  // On a narrow screen the queue and the lyrics take the same place: opening one closes the other.
  const toggleQueue = () => { if (!queueOpen && narrowPanels()) setLyricsOpen(false); setQueueOpen(!queueOpen); };
  const toggleLyrics = () => { if (!lyricsOpen && narrowPanels()) setQueueOpen(false); setLyricsOpen(!lyricsOpen); };
  const keys = useRef({ toggle, toggleQueue, toggleLyrics, play, seekTo });
  keys.current = { toggle, toggleQueue, toggleLyrics, play, seekTo };

  // Lyrics and the links to other services belong to the song that is showing.
  useEffect(() => {
    let alive = true;
    setLyrics(null);
    setLinks(null);
    const params = { token, trackId: track.id };
    call(routes.publicShareLyrics, { params }).then((l) => { if (alive) setLyrics(l); }).catch(() => { if (alive) setLyricsOpen(false); });
    call(routes.publicShareLinks, { params }).then((l) => { if (alive) setLinks(l); }).catch(() => {});
    return () => { alive = false; };
  }, [token, track.id]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '') || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keys.current, el = audio.current;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') { e.preventDefault(); k.toggle(); }
      else if (e.key === 'ArrowLeft') k.seekTo((el?.currentTime ?? 0) - 5);
      else if (e.key === 'ArrowRight') k.seekTo((el?.currentTime ?? 0) + 5);
      else if (key === 'n') void k.play(now.current.idx + 1);
      else if (key === 'p') void k.play(now.current.idx - 1);
      else if (key === 'l' && now.current.hasLyrics) k.toggleLyrics();
      else if (key === 'q') k.toggleQueue();
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  const part = time.length ? time.at / time.length : 0;
  return (
    <div className="share-wrap" style={tint ? ({ '--tint': tint } as CSSProperties) : undefined}>
      <div className="share-layout">
        <section className="share-player" aria-label={t('Shared music player')}>
          {cover
            ? <img className="share-cover" src={cover} alt={t('Album artwork')} onLoad={(e) => setTint(averageColor(e.currentTarget))} />
            : <div className="share-cover" />}
          <p className="share-eyebrow">{t('Shared music')}</p>
          <h1>{track.title}</h1>
          <p className="share-sub">{names(track)} · {track.album.title}</p>
          {share.sharedBy && <p className="share-by">{t('Shared by {name}', { name: share.sharedBy })}</p>}
          <div className="share-controls">
            <div className="share-transport">
              <button aria-label={t('Shuffle')} aria-pressed={shuffle} title={t('Shuffle')} onClick={() => setShuffle(!shuffle)}>⇄</button>
              <button aria-label={t('Previous track')} title={t('Previous')} onClick={() => void play(idx - 1)}>‹</button>
              <button className="share-play" aria-label={playing ? t('Pause') : t('Play')} onClick={toggle}>{playing ? 'Ⅱ' : '▶'}</button>
              <button aria-label={t('Next track')} title={t('Next')} onClick={() => void play(idx + 1)}>›</button>
              <button aria-label={repeat ? t('Repeat track') : t('Repeat off')} aria-pressed={repeat} title={t('Repeat')} onClick={() => setRepeat(!repeat)}>↻</button>
            </div>
            <div className="share-seek">
              <span>{fmt(time.at)}</span>
              <input type="range" min="0" max="1000" value={Math.round(part * 1000)} aria-label={t('Seek')} style={{ '--progress': `${part * 100}%` } as CSSProperties}
                onChange={(e) => seekTo((Number(e.target.value) / 1000) * time.length)} />
              <span>−{fmt(Math.max(0, time.length - time.at))}</span>
            </div>
            <div className="share-extra">
              <label className="share-volume" aria-label={t('Volume')}>{t('Volume')} <input type="range" min="0" max="1" step="0.01" defaultValue="1" aria-label={t('Volume')}
                onChange={(e) => { if (audio.current) audio.current.volume = Number(e.target.value); }} /></label>
              <button aria-expanded={queueOpen} onClick={toggleQueue}>{t('Queue')}</button>
              {hasLyrics && <button aria-expanded={lyricsOpen} onClick={toggleLyrics}>{t('Lyrics')}</button>}
              {share.allowOriginal && started?.original && <button onClick={toggleOriginal}>{original ? t('Browser-compatible audio') : t('Original quality')}</button>}
              {share.allowDownload && <button onClick={download}>{t('Download')}</button>}
            </div>
          </div>
          <p className="share-status" role="status" aria-live="polite">{status}</p>
          <div className="share-actions">
            <ServiceLinks links={links} of={share.kind === 'album' ? 'album' : 'track'} />
          </div>
          <p className="share-hint">{t('Keyboard: Space play/pause · ←/→ seek · N/P next/previous · L lyrics · Q queue')}</p>
        </section>
        {queueOpen && (
          <aside className="share-panel">
            <header className="share-queue-head"><h2>{t('Queue')} <span>({items.length})</span></h2><button onClick={toggleQueue} aria-label={t('Close queue')}>{t('Close')}</button></header>
            <ol className="share-queue">
              {items.map((song, i) => {
                const art = artUrl(song.art, 160) ?? cover;
                return (
                  <li key={`${song.id}-${i}`}>
                    <button aria-current={i === idx} onClick={() => void play(i)}>
                      {art ? <img src={art} alt="" /> : <span className="share-noart" />}
                      <span className="share-qt">{song.title}<small>{names(song)}</small></span>
                      <small>{fmt(song.durationMs / 1000)}</small>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>
        )}
        {lyricsOpen && hasLyrics && <ShareLyrics lyrics={lyrics} atMs={time.at * 1000} onSeek={(ms) => seekTo(ms / 1000)} onClose={() => setLyricsOpen(false)} />}
      </div>
      <audio ref={audio} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={onEnded}
        onLoadedMetadata={updateTime} onTimeUpdate={updateTime} onProgress={updateTime} onError={() => setStatus(t('This track could not be played.'))} />
    </div>
  );
}
