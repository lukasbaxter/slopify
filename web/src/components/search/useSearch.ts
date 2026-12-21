import type { AlbumSummary, ArtistSummary, Track } from '@slopify/contract';
import { useEffect, useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { flat, yourLibrary } from '../../state/library.ts';
import type { Hit, PlaylistSummary } from './hits.ts';

export interface SearchResults {
  top: Hit | null;
  tracks: Track[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase();

/** Top result: an artist whose name starts with the query, else the best album, artist or song. */
export function topResult(q: string, r: Pick<SearchResults, 'tracks' | 'albums' | 'artists'>): Hit | null {
  const ql = norm(q.trim());
  const [artist, album, track] = [r.artists[0], r.albums[0], r.tracks[0]];
  if (artist && norm(artist.name).startsWith(ql)) return { kind: 'Artist', item: artist };
  if (album && norm(album.title).startsWith(ql)) return { kind: 'Album', item: album };
  if (track && norm(track.title).startsWith(ql)) return { kind: 'Song', item: track };
  if (artist) return { kind: 'Artist', item: artist };
  if (album) return { kind: 'Album', item: album };
  if (track) return { kind: 'Song', item: track };
  return null;
}

const PER_KIND = 10;

/**
 * The results for what is typed. Null while nothing is typed; the last
 * answer stays up while the next one is on its way.
 */
export function useSearch(query: string): { results: SearchResults | null; error: string | null } {
  const [results, setResults] = useState<SearchResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = query.trim();

  useEffect(() => {
    if (!q) { setResults(null); setError(null); return undefined; }
    // An older query's reply must never overwrite a newer one (typing "daft"
    // showed the "daf" results, or vice versa).
    let alive = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      call(routes.search, { query: { q, limit: PER_KIND }, signal: ctrl.signal }).then((r) => {
        if (!alive) return;
        // Playlists are the listener's own: matched here, by name.
        const playlists = flat(yourLibrary.get().items, 'playlist').map((p) => p.playlist).filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
        setResults({ top: topResult(q, r), ...r, playlists });
        setError(null);
      }).catch((e: unknown) => {
        if (alive && (e as Error | null)?.name !== 'AbortError') setError(e instanceof Error ? e.message : String(e));
      });
    }, 60);
    return () => { alive = false; ctrl.abort(); clearTimeout(timer); };
  }, [q]);

  return { results, error };
}
