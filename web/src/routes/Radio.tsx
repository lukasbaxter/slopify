// Go to radio (an artist, song, album or playlist): the listener's station
// around it, kept a day, opened as a page like a Daily Mix's. It does not
// start by itself: its play button does.
import { useEffect, useRef } from 'react';
import { call, routes } from '../api/client.ts';
import { type PlaySource, said, useLoad } from '../components/collection/useCollection.ts';
import { I } from '../components/track/trackMenu.tsx';
import { radioColor } from '../lib/color.ts';
import { t } from '../lib/i18n.ts';
import { artistArt, loadCatalog } from '../state/home.ts';
import { flat, yourLibrary } from '../state/library.ts';
import { notify } from '../state/ui.ts';
import { mixSub } from './Home.tsx';
import { type Made, MadePage } from './Mix.tsx';

export type RadioKind = 'track' | 'artist' | 'album' | 'playlist';

export function Radio({ kind, id }: { kind: RadioKind; id: string }) {
  // Refresh: a new station now, not the one kept for the day.
  const fresh = useRef(false);
  const { data, loading, error, reload } = useLoad(async () => {
    const anew = fresh.current;
    fresh.current = false;
    try {
      return await call(routes.radio, { params: { kind, id }, query: { fresh: anew ? '1' : '0' } });
    } catch (e) {
      notify(said(e), 4000);
      throw e;
    }
  });
  const pictures = artistArt.use();
  const library = yourLibrary.use((l) => l.items);
  useEffect(() => { if (kind === 'artist') void loadCatalog(); }, [kind]);

  const tracks = data?.tracks;
  // The cover is what the station is around: the artist's photo, the playlist's picture, the album's or song's cover.
  const first = tracks?.[0]?.art;
  const art = kind === 'artist' ? pictures[id] ?? first
    : kind === 'playlist' ? flat(library, 'playlist').find((p) => p.playlist.id === id)?.playlist.art ?? first
    : tracks?.find((x) => (kind === 'album' ? x.album.id : x.id) === id)?.art ?? first;
  const who = [...new Set((tracks ?? []).flatMap((x) => x.artists[0]?.name ?? []))].slice(0, 3);
  const made: Made | null = data ? { title: t('{name} Radio', { name: data.name }), sub: mixSub(who), art: art ?? null, color: radioColor(id) } : null;
  const source: PlaySource | null = tracks?.length ? { kind: 'radio', seed: { kind, id } } : null;
  return (
    <MadePage
      made={made} tracks={tracks} loading={loading} failed={!!error} source={source}
      extra={{ label: t('Refresh'), icon: I.radio, onClick: () => { fresh.current = true; void reload(); } }}
    />
  );
}
