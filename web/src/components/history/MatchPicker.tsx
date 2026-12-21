// The search under an unmatched song: find the song, album or artist in the
// library that it is, and click it.
import { useEffect, useState } from 'react';
import { type Answer, artUrl, call, routes } from '../../api/client.ts';
import { N_, t } from '../../lib/i18n.ts';
import { matchCollection, matchSong, type UnmatchedSong } from '../../state/history.ts';
import { notify, warn } from '../../state/ui.ts';
import { fmtN } from './format.ts';

type Kind = 'track' | 'album' | 'artist';
type Found = Answer<typeof routes.search>;
interface Hit { id: string; title: string; sub: string; art: string | null }

const KINDS: [kind: Kind, label: string][] = [['track', N_('Song')], ['album', N_('Album')], ['artist', N_('Artist')]];

const hitsOf = (found: Found, kind: Kind): Hit[] =>
  kind === 'track' ? found.tracks.map((x) => ({ id: x.id, title: x.title, sub: [x.artists.map((a) => a.name).join(', '), x.album.title].filter(Boolean).join(' • '), art: x.art }))
    : kind === 'album' ? found.albums.map((x) => ({ id: x.id, title: x.title, sub: x.artist.name, art: x.art }))
      : found.artists.map((x) => ({ id: x.id, title: x.name, sub: '', art: x.art }));

export function MatchPicker({ song, onDone }: { song: UnmatchedSong; onDone: () => void }) {
  const [kind, setKind] = useState<Kind>('track');
  const startWith = (k: Kind) => (k === 'track' ? `${song.artist} ${song.title}` : k === 'album' ? `${song.artist} ${song.album ?? ''}` : song.artist).trim();
  const [q, setQ] = useState(() => startWith('track'));
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);

  // Search a moment after the typing stops; an answer to an older question is dropped.
  useEffect(() => {
    const words = q.trim();
    if (!words) { setFound(null); return undefined; }
    const stop = new AbortController();
    const timer = setTimeout(() => {
      call(routes.search, { query: { q: words, limit: 8 }, signal: stop.signal }).then(setFound).catch(() => {});
    }, 250);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [q]);

  const pick = (k: Kind) => { setKind(k); setQ(startWith(k)); };

  const match = async (hit: Hit) => {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === 'track') {
        const r = await matchSong(song.key, hit.id);
        notify(r.matched === 1 ? t('1 listen matched') : t('{n} listens matched', { n: fmtN(r.matched) }));
      } else {
        const r = await matchCollection(kind === 'album'
          ? { kind, targetId: hit.id, sourceName: song.album ?? '', sourceArtist: song.artist }
          : { kind, targetId: hit.id, sourceName: song.artist });
        notify(r.remaining
          ? t('{n} listens matched, {left} left to match one by one', { n: fmtN(r.matched), left: fmtN(r.remaining) })
          : t('{n} listens matched', { n: fmtN(r.matched) }));
      }
      onDone();
    } catch (e) {
      warn(t('Could not match: {error}', { error: e instanceof Error ? e.message : String(e) }));
      setBusy(false);
    }
  };

  const hits = found ? hitsOf(found, kind) : null;
  return (
    <div style={{ padding: '4px 0 16px 60px' }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        {KINDS.filter(([k]) => k !== 'album' || song.album).map(([k, label]) => <button key={k} className={`pill ${k === kind ? 'on' : ''}`} onClick={() => pick(k)}>{t(label)}</button>)}
      </div>
      <input className="settings-input" style={{ width: '100%', minWidth: 0, maxWidth: 480, marginBottom: 12 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search')} aria-label={t('Search')} autoFocus />
      {hits && hits.length === 0 && <div className="sf-empty"><p>{t('No results found')}</p></div>}
      {hits?.map((hit) => {
        const cover = artUrl(hit.art, 160);
        return (
          <a key={hit.id} role="button" tabIndex={0} className="sf-stream" onClick={() => void match(hit)}>
            <div className="sf-stream-row">
              <div className="sf-stream-main">
                <div className="sf-stream-img">{cover ? <img src={cover} alt="" loading="lazy" width={48} height={48} /> : <div className="sf-ph" />}</div>
                <div className="sf-stream-text">
                  <h4 className="sf-truncate">{hit.title}</h4>
                  <p className="sf-truncate">{hit.sub}</p>
                </div>
              </div>
            </div>
            <hr />
          </a>
        );
      })}
    </div>
  );
}
