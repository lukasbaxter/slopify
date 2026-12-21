// The empty search page: the four start tiles, a tile per genre, and the
// Made For You row.
import { type CSSProperties, useEffect } from 'react';
import { artUrl, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { artistArt, catalog, home, loadCatalog, rankTopArtists } from '../../state/home.ts';
import { genreColor, genres, loadGenres, loadMade, made } from '../../state/search.ts';
import { intents } from '../../state/session.ts';
import { LikedCover } from '../shell/libraryIcons.tsx';
import { Card } from '../ui/Card.tsx';
import { told } from './hits.ts';

const tile = (color: string) => ({ '--tile': color }) as CSSProperties;

export function StartTiles() {
  const topTracks = home.use((h) => h.topTracks);
  const art = artistArt.use();
  const { albums, artists } = catalog.use();
  useEffect(() => { void loadCatalog(); }, []);
  // Covers: the artist played most, and the first album of the library.
  const topArtist = rankTopArtists(topTracks)[0];
  const mixCover = artUrl((topArtist && art[topArtist.id]) || artists[0]?.art, 160);
  const newestCover = artUrl(albums[0]?.art, 160);
  return (
    <>
      <button className="tile" style={tile('#1e3264')} onClick={() => navigate(to.home())}>
        <span>{t('Made For You')}</span>{mixCover && <img src={mixCover} alt="" />}
      </button>
      <button className="tile" style={tile('#e13300')} onClick={() => navigate(to.albums())}>
        <span>{t('New Releases')}</span>{newestCover && <img src={newestCover} alt="" />}
      </button>
      <button className="tile" style={tile('#5038a0')} onClick={() => navigate(to.liked())}>
        <span>{t('Liked Songs')}</span><LikedCover className="tile-liked" heart={50} />
      </button>
    </>
  );
}

export function GenreTiles() {
  const list = genres.use();
  useEffect(() => { void loadGenres().catch(() => {}); }, []);
  return (
    <>
      {list.map((g) => (
        <button key={g.name} className="tile" style={tile(genreColor(list, g.name)!)} onClick={() => navigate(to.genre(g.name))}>
          <span>{g.name}</span>{g.art && <img src={artUrl(g.art, 160) ?? undefined} alt="" />}
        </button>
      ))}
    </>
  );
}

// A mix is a list the server put together: its songs are asked for, then played as they are.
async function playMix(id: string) {
  try {
    const mix = await call(routes.mix, { params: { id }, query: { tzOffset: new Date().getTimezoneOffset() } });
    if (mix.tracks.length) await intents.play({ source: { kind: 'tracks', ids: mix.tracks.map((x) => x.id), name: mix.title } });
  } catch (err) { told(err); }
}

/** The listener's themed playlists (Rock Classics, This Is ...). Nothing until there are some. */
export function MadeRow() {
  const list = made.use();
  useEffect(() => { void loadMade().catch(() => {}); }, []);
  if (!list.length) return null;
  return (
    <section className="homeshelf made-row">
      <div className="shelf-head"><h2>{t('Made For You')}</h2></div>
      <div className="shelf">
        {list.map((m) => (
          <Card key={m.id} title={m.title} subtitle={m.description} image={artUrl(m.art, 320)}
            onOpen={() => navigate(to.mix(m.id))} onPlay={() => void playMix(m.id)} />
        ))}
      </div>
    </section>
  );
}
