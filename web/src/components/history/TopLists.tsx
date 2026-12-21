// What was played most in the range: genres as chips, then tracks, artists
// and albums as carousels. Cards class for class from stats.fm's TrackCard /
// ArtistCard / AlbumCard.
import { Fragment } from 'react';
import { artUrl } from '../../api/client.ts';
import { N_, t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import type { Stats } from '../../state/history.ts';
import { mins, streams } from './format.ts';
import { Section, useRangeText } from './Section.tsx';
import { useCarousel } from './useCarousel.tsx';

type TopTrack = Stats['topTracks'][number];
type TopArtist = Stats['topArtists'][number];
type TopAlbum = Stats['topAlbums'][number];

const openAlbum = (id: string) => navigate(to.album(id));
const openArtist = (id: string) => navigate(to.artist(id));

function trackCard({ track, count, seconds }: TopTrack, i: number) {
  const cover = artUrl(track.art, 320);
  return (
    <div className="sf-track-card">
      <a role="button" tabIndex={0} onClick={() => openAlbum(track.album.id)} title={t('Open album')}>
        <div className="sf-square">{cover ? <img src={cover} alt="" loading="lazy" width={160} height={160} /> : <div className="sf-ph" />}</div>
        <h4 className="sf-clamp2">{i + 1}. {track.title}</h4>
      </a>
      <p className="sf-clamp2" title={`${mins(seconds)} • ${streams(count)}`}>
        {mins(seconds)} • {streams(count)} • <span>{track.artists.map((a, n) => (
          <Fragment key={a.id}>{n ? ', ' : ''}<a role="button" tabIndex={0} className="sf-artist-link" onClick={() => openArtist(a.id)}>{a.name}</a></Fragment>
        ))}</span>
      </p>
    </div>
  );
}

function artistCard({ artist, count, seconds }: TopArtist, i: number) {
  const picture = artUrl(artist.art, 320);
  return (
    <a role="button" tabIndex={0} className="sf-artist-card" onClick={() => openArtist(artist.id)}>
      <div className="sf-avatar" style={{ width: 160, height: 160 }}>{picture ? <img src={picture} alt="" loading="lazy" /> : <p>{(artist.name || '?').slice(0, 1).toUpperCase()}</p>}</div>
      <div className="sf-artist-text">
        <h4 className="sf-clamp2">{i + 1}. {artist.name}</h4>
        <p className="sf-clamp2 sf-tight">{mins(seconds)} • {streams(count)}</p>
      </div>
    </a>
  );
}

function albumCard({ album, count, seconds }: TopAlbum, i: number) {
  const cover = artUrl(album.art, 320);
  return (
    <a role="button" tabIndex={0} className="sf-album-card" onClick={() => openAlbum(album.id)}>
      <div className="sf-square">{cover ? <img src={cover} alt="" loading="lazy" width={160} height={160} /> : <div className="sf-ph" />}</div>
      <div className="sf-album-text">
        <h4 className="sf-clamp2">{i + 1}. {album.title}</h4>
        <p className="sf-truncate">{mins(seconds)} • {streams(count)}</p>
      </div>
    </a>
  );
}

export function TopLists({ stats: st }: { stats: Stats }) {
  const desc = useRangeText();
  const tracks = useCarousel({ items: st.topTracks, itemHeight: 276, render: trackCard });
  const artists = useCarousel({ items: st.topArtists, itemHeight: 262, render: artistCard });
  const albums = useCarousel({ items: st.topAlbums, itemHeight: 255, render: albumCard });
  return (
    <>
      <Section title={t('Top genres')} description={desc(N_('Your top genres {range}'), N_('Your top genres'))}>
        {st.topGenres.length ? (
          <ul className="sf-chips">{st.topGenres.map((g) => <li key={g.name} className="sf-chip"><a>{g.name.toLowerCase()}</a></li>)}</ul>
        ) : <div className="sf-empty"><p>{t('Not enough data to complete this list')}</p></div>}
      </Section>
      <Section title={t('Top tracks')} description={desc(N_('Your top tracks {range}'), N_('Your top tracks'))} tools={tracks.tools}>{tracks.body}</Section>
      <Section title={t('Top artists')} description={desc(N_('Your top artists {range}'), N_('Your top artists'))} tools={artists.tools}>{artists.body}</Section>
      <Section title={t('Top albums')} description={desc(N_('Your top albums {range}'), N_('Your top albums'))} tools={albums.tools}>{albums.body}</Section>
    </>
  );
}
