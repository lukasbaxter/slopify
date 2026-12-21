// Pages the server put together for the listener: a Daily Mix, a top mix,
// Your Top Songs of a year. Shown like a playlist (list, play, shuffle)
// rather than played blind. A radio station (Radio.tsx) looks the same.
import type { Track } from '@slopify/contract';
import { type ReactNode, useMemo, useState } from 'react';
import { artUrl, call, routes } from '../api/client.ts';
import { ActionBar, queueEntry, useAddToPlaylist } from '../components/collection/ActionBar.tsx';
import { ByMix, EntityHero, LoadingPage, MixCover, shortDuration, totalMs, useHero } from '../components/collection/EntityHero.tsx';
import { TrackList } from '../components/collection/TrackList.tsx';
import { type PlaySource, type Row, playRow, useLoad } from '../components/collection/useCollection.ts';
import { I } from '../components/track/trackMenu.tsx';
import type { MenuEntry } from '../components/ui/ContextMenu.tsx';
import { MIX_COLORS, TOP_COLORS, radioColor } from '../lib/color.ts';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { type Mix as MixSummary, artistArt, home } from '../state/home.ts';
import { isMobile } from '../state/ui.ts';
import { mixSub, topSongsSub } from './Home.tsx';

/** What the header of such a page says. */
export interface Made {
  title: string;
  /** Who is in it, or what it is. */
  sub: string | null;
  art: string | null;
  color: string;
  /** The server drew the whole cover, so no name band on top of it. */
  drawn?: boolean;
}

const NONE: readonly Track[] = [];

export interface MadePageProps {
  /** Null until it is known what the page is. */
  made: Made | null;
  tracks: readonly Track[] | undefined;
  loading: boolean;
  failed: boolean;
  /** Null: nothing to play yet. */
  source: PlaySource | null;
  /** The page's own line in the ⋯ menu: its radio, or a refresh. */
  extra?: MenuEntry;
  /** Shown above the header. */
  children?: ReactNode;
}

export function MadePage({ made, tracks = NONE, loading, failed, source, extra, children }: MadePageProps) {
  const phone = isMobile.use();
  const rows = useMemo<Row[]>(() => tracks.map((track, index) => ({ key: `${track.id}-${index}`, track, index })), [tracks]);
  const addTo = useAddToPlaylist(tracks);
  const hero = useHero(null, made?.color);
  const [find, setFind] = useState('');
  if (loading && !made?.title && !phone) return <LoadingPage />;

  const title = made?.title ?? '';
  const total = totalMs(tracks);
  return (
    <div className="content" style={hero.style}>
      {children}
      <EntityHero
        kind={t('Playlist')} title={title} tracks={tracks}
        cover={<MixCover art={made?.art} color={made?.color ?? ''} band={made?.drawn ? null : title} />}
        by={made && <ByMix color={made.color} sub={made.sub} />}
        stats={[made?.sub, total ? shortDuration(total) : null].filter(Boolean).join(' • ')}
      />
      <ActionBar
        name={title} tracks={tracks} source={source} menu={[queueEntry(tracks), extra, addTo]}
        header={{ image: artUrl(made?.art, 160), title, sub: t('Playlist') }}
        find={{ value: find, set: setFind }}
      />
      <TrackList
        rows={rows} find={find}
        onPlay={(row) => { if (source) playRow(source, row); }}
        empty={loading ? null : failed ? t('Couldn’t load this — try again.') : t('This playlist is empty.')}
      />
    </div>
  );
}

// A list the server put together is played as it is shown: its songs, under its name.
const songs = (tracks: readonly Track[] | undefined, name: string): PlaySource | null =>
  (tracks?.length ? { kind: 'tracks', ids: tracks.map((x) => x.id), name } : null);
// A mix lasts the listener's own day.
const today = () => ({ tzOffset: new Date().getTimezoneOffset() });

function describe(mix: MixSummary, place: number, artistPicture: string | null | undefined): Made {
  // Daily Mixes are numbered and coloured by their place on Home.
  const numbered = mix.kind === 'daily' && place >= 0;
  const who = mixSub(mix.artists);
  return {
    title: numbered ? t('Daily Mix {n}', { n: place + 1 }) : mix.title,
    sub: mix.kind === 'daily' || mix.kind === 'genre' ? who ?? (mix.description || null) : mix.description || who,
    // Until the server has drawn the cover, the photo of the artist the mix is built around.
    art: mix.art ?? artistPicture ?? null,
    color: numbered ? MIX_COLORS[place % MIX_COLORS.length]! : radioColor(mix.id),
    drawn: !!mix.art,
  };
}

export function Mix({ id }: { id: string }) {
  const { dailyMixes, topMixes } = home.use();
  const pictures = artistArt.use();
  const { data, loading, error } = useLoad(async () => {
    const query = today();
    const [mix, daily] = await Promise.all([
      call(routes.mix, { params: { id }, query }),
      id.startsWith('daily:') && !home.get().dailyMixes.length ? call(routes.stations, { query }) : home.get().dailyMixes,
    ]);
    return { mix, place: daily.findIndex((m) => m.id === id) };
  });
  const known = data?.mix ?? [...dailyMixes, ...topMixes].find((m) => m.id === id);
  const place = data?.place ?? dailyMixes.findIndex((m) => m.id === id);
  const artist = id.startsWith('daily:') ? id.slice('daily:'.length) : null;
  const made = known ? describe(known, place, artist ? pictures[artist] : null) : null;
  return (
    <MadePage
      made={made} tracks={data?.mix.tracks} loading={loading} failed={!!error}
      source={songs(data?.mix.tracks, made?.title ?? '')}
      // A Daily Mix's radio is its artist's.
      extra={artist ? { label: t('Go to radio'), icon: I.radio, onClick: () => navigate(to.radio('artist', artist)) } : null}
    >
      {error && <div className="banner error">{error}</div>}
    </MadePage>
  );
}

// Your Top Songs <year>: the year's most played songs (the server ranks the
// account's own plays), shown like a Daily Mix.
export function TopSongs({ year }: { year: number }) {
  const years = home.use((h) => h.topYears);
  const { data, loading, error } = useLoad(async () => {
    const query = today();
    const [top, all] = await Promise.all([
      call(routes.topSongs, { params: { year }, query }),
      home.get().topYears.length ? home.get().topYears : call(routes.topSongsYears, { query }),
    ]);
    return { tracks: top.map((x) => x.track), years: all };
  });
  const list = data?.years ?? years;
  const place = Math.max(0, list.findIndex((y) => y.year === year));
  const made: Made = {
    title: t('Top Songs {year}', { year }),
    sub: topSongsSub(year),
    art: list[place]?.year === year ? list[place]?.top?.art ?? null : data?.tracks[0]?.art ?? null,
    color: TOP_COLORS[place % TOP_COLORS.length]!,
  };
  return (
    <MadePage made={made} tracks={data?.tracks} loading={loading} failed={!!error} source={songs(data?.tracks, made.title)}>
      {error && <div className="banner error">{error}</div>}
    </MadePage>
  );
}
