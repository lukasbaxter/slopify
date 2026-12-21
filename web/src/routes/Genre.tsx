import type { AlbumSummary } from '@slopify/contract';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { artUrl, call, routes } from '../api/client.ts';
import { ShuffleGlyph } from '../components/controls/icons.tsx';
import { Card, PlayGlyph } from '../components/ui/Card.tsx';
import { FittedTitle } from '../components/ui/FittedTitle.tsx';
import { phoneHero } from '../lib/color.ts';
import { t } from '../lib/i18n.ts';
import { navigate, to } from '../lib/router.ts';
import { genreColor, genres, loadGenres } from '../state/search.ts';
import { intents } from '../state/session.ts';
import { isMobile, notify } from '../state/ui.ts';

const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));

function AlbumCard({ album, year = false }: { album: AlbumSummary; year?: boolean }) {
  return (
    <Card title={album.title} subtitle={`${album.artist.name}${year && album.year ? ` • ${album.year}` : ''}`} image={artUrl(album.art, 320)}
      onOpen={() => navigate(to.album(album.id))}
      onPlay={() => void intents.play({ source: { kind: 'album', id: album.id } }).catch(told)} />
  );
}

/** The page a genre tile opens: its albums, and play / shuffle of the genre's mix. */
export function Genre({ name }: { name: string }) {
  const phone = isMobile.use();
  const list = genres.use();
  const known = list.find((g) => g.name === name);
  const [albums, setAlbums] = useState<AlbumSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const loading = albums === null && !failed;

  useEffect(() => {
    const ctrl = new AbortController();
    void loadGenres().catch(() => {});
    setAlbums(null);
    setFailed(false);
    call(routes.genreAlbums, { params: { name }, signal: ctrl.signal })
      .then((r) => setAlbums(r.items))
      .catch(() => { if (!ctrl.signal.aborted) setFailed(true); });
    return () => ctrl.abort();
  }, [name]);

  const recent = useMemo(() => [...(albums ?? [])].sort((a, b) => b.addedAt - a.addedAt).slice(0, 12), [albums]);

  // A genre mix: everything in the genre, leaning toward plays and likes.
  const playMix = async (shuffle: boolean) => {
    try {
      const mix = await call(routes.mix, { params: { id: `genre:${name}` }, query: { tzOffset: new Date().getTimezoneOffset() } });
      if (!mix.tracks.length) return;
      await intents.play({ source: { kind: 'tracks', ids: mix.tracks.map((x) => x.id), name: mix.title }, ...(shuffle ? { shuffle: true } : {}) });
    } catch (err) { told(err); }
  };

  const color = genreColor(list, name) ?? '#3d3c3c';
  const meta = known ? t('{songs} songs • {albums} albums', { songs: known.tracks.toLocaleString(), albums: known.albums.toLocaleString() })
    : loading ? t('Loading…')
    : failed ? t('Couldn’t load this — try again')
    : albums?.length ? '' : t('Nothing in this genre yet');

  return (
    <div className="content" style={{ '--hero': phone ? phoneHero(color) : color } as CSSProperties}>
      <header className="hero tinted browse-hero">
        <div style={{ minWidth: 0 }}>
          <div className="kind">{t('Genre')}</div>
          <FittedTitle text={name} maxLines={2} />
          <p className="hero-meta">{meta}</p>
        </div>
      </header>
      <div className="actions">
        <button className="iconbtn shuffle" onClick={() => void playMix(true)} title={t('Shuffle')}><ShuffleGlyph size={24} /></button>
        <button className="bigplay" onClick={() => void playMix(false)} title={t('Play')}><PlayGlyph size={24} /></button>
      </div>
      <div className="pad">
        {albums && albums.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('Albums')}</h2></div>
            <div className="grid">
              {albums.slice(0, 18).map((a) => <AlbumCard key={a.id} album={a} year />)}
            </div>
          </section>
        )}
        {recent.length > 0 && (
          <section>
            <div className="shelf-head"><h2>{t('New additions')}</h2></div>
            <div className="shelf">
              {recent.map((a) => <AlbumCard key={a.id} album={a} />)}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
