import type { Track } from '@slopify/contract';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { artUrl, call, routes, type Answer } from '../api/client.ts';
import { ArtistActions } from '../components/artist/ArtistActions.tsx';
import { Discography } from '../components/artist/Discography.tsx';
import { TrackRow } from '../components/track/TrackRow.tsx';
import { Card } from '../components/ui/Card.tsx';
import { FittedTitle } from '../components/ui/FittedTitle.tsx';
import { heroTint, vibrantColor, type Rgb } from '../lib/color.ts';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { home } from '../state/home.ts';
import { intents } from '../state/session.ts';
import { isMobile, notify } from '../state/ui.ts';

type ArtistAnswer = Answer<typeof routes.artist>;
interface ArtistPage { artist: ArtistAnswer; tracks: Track[]; total: number }

const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));

// Painted from the copy kept the last time it was open, then asked for again.
const seen = new Map<string, ArtistPage>();

function useArtist(id: string) {
  const [page, setPage] = useState<ArtistPage | null>(() => seen.get(id) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    setPage(seen.get(id) ?? null);
    setError(null);
    Promise.all([
      call(routes.artist, { params: { id }, signal: ctrl.signal }),
      call(routes.artistTracks, { params: { id }, query: { limit: 200 }, signal: ctrl.signal }),
    ]).then(([artist, tracks]) => {
      const next = { artist, tracks: tracks.items, total: tracks.total };
      seen.set(id, next);
      setPage(next);
    }).catch((e: unknown) => {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    });
    return () => ctrl.abort();
  }, [id]);
  return { page, error };
}

/** The header's colour: the most prominent colour of the artist's picture. */
function useTint(art: string | null | undefined, phone: boolean): string | null {
  const [rgb, setRgb] = useState<Rgb | null>(null);
  useEffect(() => {
    let alive = true;
    setRgb(null);
    void vibrantColor(artUrl(art, 160)).then((c) => { if (alive) setRgb(c); });
    return () => { alive = false; };
  }, [art]);
  return heroTint(rgb, phone);
}

export function Artist({ id }: { id: string }) {
  const { page, error } = useArtist(id);
  const phone = isMobile.use();
  const artist = page?.artist;
  const tint = useTint(artist?.art, phone);
  // Artist page "Popular": 5 rows, "See more" expands to 10, like Spotify.
  const [expanded, setExpanded] = useState(false);

  // What this account plays most leads; the rest follow as the server lists them.
  const tracks = useMemo(() => {
    const plays = new Map(home.get().topTracks.map((x) => [x.track.id, x.plays]));
    return [...(page?.tracks ?? [])].sort((a, b) => (plays.get(b.id) ?? 0) - (plays.get(a.id) ?? 0));
  }, [page?.tracks]);

  // Phone: no black "dots" pane between pages; the page slides in with a
  // skeleton title and the cover, and fills as the data lands.
  if (!artist && !error && !phone) {
    return (
      <div className="content loading-screen">
        <div className="dots"><i /><i /><i /></div>
      </div>
    );
  }

  // A wide picture of their own when there is one, else their portrait.
  // The wide one is asked for as stored: the sized copies are squares.
  const banner = artist ? artUrl(artist.backdrop) ?? artUrl(artist.art, 640) : null;
  const playFrom = (track: Track) => void intents.play({ source: { kind: 'artist', id }, startTrackId: track.id }).catch(told);

  return (
    // The colour lives on the page wrapper so the band behind the action bar
    // (.actions::before) sees it too, not just the header.
    <div className="content " style={tint ? ({ '--hero': tint } as CSSProperties) : undefined}>
      {error && <div className="banner error">{error}</div>}

      <header className={`hero artist ${banner ? 'with-banner' : ''} ${tint ? 'tinted' : ''}`} style={banner ? ({ '--banner': `url("${banner}")` } as CSSProperties) : undefined}>
        {banner ? null : (
          <button className="hero-cover " disabled>
            <img alt="" />
          </button>
        )}
        <div style={{ minWidth: 0 }}>
          <span className="verified">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
              <path d="M12 2 9.6 4.6 6.1 4l-.6 3.5L2 9.6 4.6 12 2 14.4l3.5 2.1.6 3.5 3.5-.6L12 22l2.4-2.6 3.5.6.6-3.5 3.5-2.1L19.4 12 22 9.6l-3.5-2.1-.6-3.5-3.5.6L12 2zm-1.2 13.6L7 11.8l1.4-1.4 2.4 2.4 4.8-4.8L17 9.4l-6.2 6.2z" />
            </svg>
            {t('Verified Artist')}
          </span>
          {artist?.name ? <FittedTitle text={artist.name} maxLines={2} /> : <i className="sk-line sk-title" aria-hidden="true" />}
          <p className="hero-meta">
            {t('{n} songs in your library', { n: page?.total ?? 0 })}
          </p>
        </div>
      </header>

      <ArtistActions artist={{ id, name: artist?.name ?? '', art: artist?.art ?? null }} tracks={tracks} />

      <div className="pad">
        <section>
          <div className="shelf-head"><h2>{t('Popular')}</h2></div>
          <div className="tracklist popular" style={{ padding: 0 }}>
            {/* Spotify's Popular rows: 40px cover next to the number, title
                only, no artist line. */}
            {tracks.slice(0, expanded ? 10 : 5).map((x, i) => (
              <TrackRow key={x.id} track={x} index={i + 1} showArt subtitle={phone ? x.album.title || null : null} onPlay={() => playFrom(x)} />
            ))}
          </div>
          {tracks.length > 5 && (
            <button className="seemore" onClick={() => setExpanded((v) => !v)}>
              {expanded ? t('Show less') : t('See more')}
            </button>
          )}
        </section>
        <Discography albums={artist?.albums ?? []} />
        {artist && artist.appearsOn.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('Appears On')}</h2></div>
            <div className="shelf">
              {artist.appearsOn.map((a) => (
                <Card key={a.id} title={a.title} subtitle={a.artist.name} image={artUrl(a.art, 320)}
                  onOpen={() => navigate(to.album(a.id))}
                  onPlay={() => void intents.play({ source: { kind: 'album', id: a.id } }).catch(told)} />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
