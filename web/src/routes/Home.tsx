import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { artUrl, call, routes } from '../api/client.ts';
import { Card, CardPlay, FadeImg } from '../components/ui/Card.tsx';
import { FilterPills } from '../components/ui/FilterPills.tsx';
import { Shelf } from '../components/ui/Shelf.tsx';
import { MIX_COLORS, TOP_COLORS, inkOn, radioColor } from '../lib/color.ts';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { artistArt, catalog, home, loadHome, rankTopArtists, type ArtistRef, type HomeData } from '../state/home.ts';
import { flat, yourLibrary } from '../state/library.ts';
import { intents } from '../state/session.ts';
import { isMobile, notify } from '../state/ui.ts';

// Shortcut tile labels: Spotify drops "(Radio Edit)", "(feat. …)", "- Remaster"
// style suffixes on the small tiles. Only the label changes, never the item.
export function tileTitle(name: string): string {
  return name
    .replace(/\s*[([](?:feat|ft|with|featuring|radio edit|remaster|remastered|deluxe|version|edit|mix|live|bonus)[^)\]]*[)\]]/gi, '')
    .replace(/\s+[-–]\s+(?:\d{4}\s+)?(?:remaster|remastered|radio edit|single version|deluxe|live|edit|version|mix).*$/i, '')
    .trim() || name;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return t('Good morning');
  if (h < 18) return t('Good afternoon');
  return t('Good evening');
}

/** "Drake, Future, Travis Scott and more": who is in today's mix or a radio. */
export const mixSub = (artists: string[] | null | undefined, fallback?: string): string | null =>
  artists?.length ? t('{name} and more', { name: artists.join(', ') }) : fallback ? t('{name} and more', { name: fallback }) : null;

export const topSongsSub = (year: number): string =>
  year === new Date().getFullYear() ? t('Your most played songs of {year} so far', { year }) : t('The songs you played most in {year}', { year });

const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));
type Source = Parameters<typeof intents.play>[0]['source'];
const play = (source: Source) => void intents.play({ source }).catch(told);
const tzOffset = () => new Date().getTimezoneOffset();
/** A mix is a list the server put together: its songs are asked for, then played as they are. */
async function playMix(id: string) {
  try {
    const mix = await call(routes.mix, { params: { id }, query: { tzOffset: tzOffset() } });
    if (mix.tracks.length) await intents.play({ source: { kind: 'tracks', ids: mix.tracks.map((tr) => tr.id), name: mix.title } });
  } catch (err) { told(err); }
}
async function playTopSongs(year: number) {
  try {
    const top = await call(routes.topSongs, { params: { year }, query: { tzOffset: tzOffset() } });
    if (top.length) await intents.play({ source: { kind: 'tracks', ids: top.map((x) => x.track.id), name: t('Top Songs {year}', { year }) } });
  } catch (err) { told(err); }
}
const onEnter = (fn: () => void) => (e: { key: string }) => { if (e.key === 'Enter') fn(); };

interface MixTileProps {
  label: string;
  sub: string | null;
  image: string | null;
  color: string;
  /** The server drew the whole cover (Daily Mix, top mix), so no band on top and, like Spotify's, only who is in it below. */
  drawn?: boolean;
  onOpen: () => void;
  onPlay: () => void;
}
function MixTile({ label, sub, image, color, drawn, onOpen, onPlay }: MixTileProps) {
  return (
    <div className={`card mixcard${drawn ? ' drawn' : ''}`} onClick={onOpen} role="button" tabIndex={0} aria-label={label}
      onKeyDown={onEnter(onOpen)}>
      <div className="card-art mixart" style={{ '--mix': color, '--mix-ink': inkOn(color) } as CSSProperties}>
        {image ? <FadeImg src={image} /> : <div className="ph" />}
        {!drawn && <div className="mixband">{label}</div>}
        <CardPlay onPlay={onPlay} />
      </div>
      {!drawn && <div className="card-title">{label}</div>}
      <div className="card-sub">{sub}</div>
    </div>
  );
}

function LikedCover({ className = '', heart = 45 }: { className?: string; heart?: number }) {
  return (
    <div className={`liked-art ${className}`} style={{ '--heart': `${heart}%` } as CSSProperties}>
      <svg viewBox="0 0 16 16" fill="#fff" aria-hidden="true">
        <path d="M15.724 4.22A4.313 4.313 0 0 0 12.192.814a4.269 4.269 0 0 0-3.622 1.13.837.837 0 0 1-1.14 0 4.272 4.272 0 0 0-6.21 5.855l5.916 7.05a1.128 1.128 0 0 0 1.727 0l5.916-7.05a4.228 4.228 0 0 0 .945-3.577z" />
      </svg>
    </div>
  );
}

interface ShortcutProps {
  title: string;
  image?: string | null;
  liked?: boolean;
  /** An artist. Artists are circles everywhere, on these tiles too. */
  round?: boolean;
  onOpen: () => void;
  onPlay: () => void;
}
function Shortcut({ title, image, liked, round, onOpen, onPlay }: ShortcutProps) {
  return (
    <div className="shortcut" onClick={onOpen} role="button" tabIndex={0} onKeyDown={onEnter(onOpen)}>
      {liked ? (
        <LikedCover className="shortcut-art" />
      ) : image ? (
        <FadeImg className={`shortcut-art${round ? ' round' : ''}`} src={image} />
      ) : (
        <div className={`shortcut-art ph${round ? ' round' : ''}`} />
      )}
      <span className="shortcut-title">{tileTitle(title)}</span>
      <CardPlay className="card-play shortcut-play" onPlay={onPlay} />
    </div>
  );
}

type Pick = HomeData['recents'][number];
const pickId = (p: Pick) => (p.kind === 'album' ? p.album.id : p.kind === 'playlist' ? p.playlist.id : p.artist.id);

function ShortcutOf({ pick }: { pick: Pick }) {
  if (pick.kind === 'playlist') {
    const p = pick.playlist;
    return <Shortcut title={p.name} image={artUrl(p.art, 160)} onOpen={() => navigate(to.playlist(p.id))} onPlay={() => play({ kind: 'playlist', id: p.id })} />;
  }
  if (pick.kind === 'artist') {
    const a = pick.artist;
    return <Shortcut round title={a.name} image={artUrl(a.art, 160)} onOpen={() => navigate(to.artist(a.id))} onPlay={() => play({ kind: 'artist', id: a.id })} />;
  }
  const a = pick.album;
  return <Shortcut title={a.title} image={artUrl(a.art, 160)} onOpen={() => navigate(to.album(a.id))} onPlay={() => play({ kind: 'album', id: a.id })} />;
}

function ArtistShelf({ title, artists, onSeeAll }: { title: string; artists: ArtistRef[]; onSeeAll: () => void }) {
  const art = artistArt.use();
  return (
    <Shelf home title={title} onSeeAll={onSeeAll}>
      {artists.map((a) => (
        <Card key={a.id} fade round title={a.name} subtitle={t('Artist')} image={artUrl(art[a.id], 320)}
          onOpen={() => navigate(to.artist(a.id))} onPlay={() => play({ kind: 'radio', seed: { kind: 'artist', id: a.id } })} />
      ))}
    </Shelf>
  );
}

/**
 * Home. Structure follows Spotify's: greeting + 8 shortcuts (what was played
 * last, so there is no Recently played shelf as well), then Made For You,
 * Your top mixes, Jump back in, Your top artists, Your Top Songs.
 *
 * Daily Mixes are real: each is the server's mix seeded from one of your
 * most-played artists, which is functionally what Spotify's artist-clustered
 * mixes are, kept for your local day. Made For You is the Daily Mixes and
 * nothing else: no weekly or daily playlists.
 */
export function Home() {
  const { recents, topTracks, recentArtists, dailyMixes, topMixes, topYears } = home.use();
  const library = yourLibrary.use((l) => l.items);
  const albums = catalog.use((c) => c.albums);
  const art = artistArt.use();
  useEffect(() => { loadHome(); }, []);

  // Shortcuts: Liked Songs first, then the latest album, playlist and artist
  // you picked and played from (not what autoplay went on to), to 8; a new
  // account's are filled up from its playlists and the library.
  const shortcuts = useMemo(() => {
    const playlists = flat(library, 'playlist');
    const out: Pick[] = [];
    const add = (p: Pick) => { if (out.length < 7 && !out.some((o) => pickId(o) === pickId(p))) out.push(p); };
    for (const p of recents) add(p.kind === 'playlist' ? playlists.find((x) => x.playlist.id === p.playlist.id) ?? p : p);
    for (const p of playlists) add(p);
    for (const album of albums) add({ kind: 'album', album });
    return out;
  }, [recents, library, albums]);
  const topArtists = useMemo(() => rankTopArtists(topTracks).slice(0, 16), [topTracks]);

  // Phone: the All / Music / Artists chips filter the feed in place (Spotify's
  // behaviour); the desktop chips still open the Albums / Artists pages.
  const phone = isMobile.use();
  const [filter, setFilter] = useState<'all' | 'music' | 'artists'>('all');
  const showMusic = !phone || filter !== 'artists';
  const showArtists = !phone || filter !== 'music';
  const chips: [key: typeof filter, label: string][] = [['all', t('All')], ['music', t('Music')], ['artists', t('Artists')]];
  // Phone: the chip row sticks to the top; once the page has scrolled it gets
  // a solid background (the home gradient scrolls away underneath). A class
  // toggle from a passive scroll listener, no state, no re-render.
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current, scroller = bar?.closest('.content');
    if (!bar || !scroller) return undefined;
    const on = () => bar.classList.toggle('stuck', scroller.scrollTop > 8);
    scroller.addEventListener('scroll', on, { passive: true });
    on();
    return () => scroller.removeEventListener('scroll', on);
  }, []);

  return (
    <div className="content">
      <div className="contentbar" ref={barRef}>
        {phone ? (
          <div className="pills">
            {chips.map(([k, label]) => (
              <button key={k} className={`pill ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{label}</button>
            ))}
          </div>
        ) : <FilterPills where="all" />}
      </div>

      <div className="pad home">
        <h1 className="greeting">{greeting()}</h1>

        {showMusic && <div className="shortcuts">
          <Shortcut title={t('Liked Songs')} liked onOpen={() => navigate(to.liked())} onPlay={() => play({ kind: 'liked' })} />
          {shortcuts.map((s) => <ShortcutOf key={pickId(s)} pick={s} />)}
        </div>}

        {showMusic && dailyMixes.length > 0 && (
          <Shelf home title={t('Made For You')}>
            {dailyMixes.map((m, i) => (
              // Until the server has drawn the tile, the photo of the artist the mix is built around.
              <MixTile key={m.id} label={t('Daily Mix {n}', { n: i + 1 })} sub={mixSub(m.artists)} drawn={!!m.art}
                image={artUrl(m.art ?? art[m.id.replace(/^daily:/, '')], 320)} color={MIX_COLORS[i % MIX_COLORS.length]!}
                onOpen={() => navigate(to.mix(m.id))} onPlay={() => void playMix(m.id)} />
            ))}
          </Shelf>
        )}

        {showMusic && topMixes.length > 0 && (
          <Shelf home title={t('Your top mixes')}>
            {topMixes.map((m) => (
              <MixTile key={m.id} drawn label={m.title} sub={mixSub(m.artists)} color={radioColor(m.id)} image={artUrl(m.art, 320)}
                onOpen={() => navigate(to.mix(m.id))} onPlay={() => void playMix(m.id)} />
            ))}
          </Shelf>
        )}

        {showArtists && recentArtists.length > 0 && (
          <ArtistShelf title={t('Jump back in')} artists={recentArtists} onSeeAll={() => navigate(to.artists())} />
        )}

        {showArtists && topArtists.length > 0 && (
          <ArtistShelf title={t('Your top artists')} artists={topArtists} onSeeAll={() => navigate(to.topArtists())} />
        )}

        {showMusic && topYears.length > 0 && (
          <Shelf home title={t('Your Top Songs')}>
            {topYears.map((y, i) => (
              <MixTile key={y.year} label={t('Top Songs {year}', { year: y.year })} sub={topSongsSub(y.year)}
                image={artUrl(y.top?.art, 320)} color={TOP_COLORS[i % TOP_COLORS.length]!}
                onOpen={() => navigate(to.topSongs(y.year))} onPlay={() => void playTopSongs(y.year)} />
            ))}
          </Shelf>
        )}
      </div>
    </div>
  );
}
