// The "Show all" grids: every album, every artist, and the whole ranking of
// the artists played most.
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { artUrl } from '../api/client.ts';
import { Card } from '../components/ui/Card.tsx';
import { FilterPills } from '../components/ui/FilterPills.tsx';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { artistArt, catalog, home, loadCatalog, loadHome, rankTopArtists, type ArtistRef } from '../state/home.ts';
import { intents } from '../state/session.ts';
import { notify } from '../state/ui.ts';

const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));

function Grid({ where, title, children }: { where: 'albums' | 'artists' | 'topArtists'; title: string; children: ReactNode }) {
  return (
    <div className="content">
      <div className="contentbar">
        <FilterPills where={where} />
      </div>
      <div className="pad">
        <h2 style={{ margin: '0 0 16px', fontSize: 24 }}>{title}</h2>
        <div className="grid">{children}</div>
      </div>
    </div>
  );
}

function ArtistCard({ artist, art }: { artist: ArtistRef; art: string | null | undefined }) {
  return (
    <Card title={artist.name} subtitle={t('Artist')} round image={artUrl(art, 320)}
      onOpen={() => navigate(to.artist(artist.id))}
      onPlay={() => void intents.play({ source: { kind: 'artist', id: artist.id } }).catch(told)} />
  );
}

export function AllAlbums() {
  const albums = catalog.use((c) => c.albums);
  useEffect(() => { void loadCatalog(); }, []);
  return (
    <Grid where="albums" title={t('Albums')}>
      {albums.map((a) => (
        <Card key={a.id} title={a.title} subtitle={a.artist.name} image={artUrl(a.art, 320)}
          onOpen={() => navigate(to.album(a.id))}
          onPlay={() => void intents.play({ source: { kind: 'album', id: a.id } }).catch(told)} />
      ))}
    </Grid>
  );
}

export function AllArtists() {
  const artists = catalog.use((c) => c.artists);
  useEffect(() => { void loadCatalog(); }, []);
  return (
    <Grid where="artists" title={t('Artists')}>
      {artists.map((a) => <ArtistCard key={a.id} artist={a} art={a.art} />)}
    </Grid>
  );
}

/** Home's ranking, in its order, not the library's A to Z. */
export function TopArtists() {
  const top = home.use((h) => h.topTracks);
  const art = artistArt.use();
  // Home is gone while this is up, so a newer answer is picked up here.
  useEffect(() => { loadHome(); }, []);
  return (
    <Grid where="topArtists" title={t('Your top artists')}>
      {rankTopArtists(top).map((a) => <ArtistCard key={a.id} artist={a} art={art[a.id]} />)}
    </Grid>
  );
}
