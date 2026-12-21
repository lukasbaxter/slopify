// One thing found by a search, and what opening or playing it does.
import type { AlbumSummary, ArtistSummary, Track } from '@slopify/contract';
import type { Answer, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';
import { type HitKind, type RecentSearch, rememberSearch } from '../../state/search.ts';
import { intents } from '../../state/session.ts';
import { notify } from '../../state/ui.ts';

export type PlaylistSummary = Answer<typeof routes.playlists>[number];
export type Hit =
  | { kind: 'Artist'; item: ArtistSummary }
  | { kind: 'Album'; item: AlbumSummary }
  | { kind: 'Song'; item: Track }
  | { kind: 'Playlist'; item: PlaylistSummary };

export const told = (err: unknown) => notify(err instanceof Error ? err.message : String(err));

export const kindLabel = (kind: HitKind): string => ({ Artist: t('Artist'), Album: t('Album'), Song: t('Song'), Playlist: t('Playlist') })[kind] ?? kind;

/** The "Kind • detail" line under a result's name. */
export function subOf(hit: Hit): string {
  if (hit.kind === 'Artist') return t('Artist');
  if (hit.kind === 'Playlist') return t('Playlist');
  if (hit.kind === 'Album') return [t('Album'), hit.item.year || '', hit.item.artist.name].filter(Boolean).join(' • ');
  return [t('Song'), hit.item.artists.map((a) => a.name).join(', ') || hit.item.albumArtist.name].filter(Boolean).join(' • ');
}

export const hitName = (hit: Hit): string => (hit.kind === 'Artist' || hit.kind === 'Playlist' ? hit.item.name : hit.item.title);

/** What is kept of a result once it was opened or played. */
export const toRecent = (q: string, hit: Hit): RecentSearch => ({
  q: q.trim(),
  kind: hit.kind,
  id: hit.item.id,
  art: hit.item.art,
  albumId: hit.kind === 'Song' ? hit.item.album.id : null,
  name: hitName(hit),
  sub: subOf(hit),
});

// A song opens its album (its single's page): playing stays on the explicit
// play affordances, like the top result card.
export function openEntry(x: RecentSearch) {
  if (x.kind === 'Song') { if (x.albumId) navigate(to.album(x.albumId)); }
  else if (x.kind === 'Artist') navigate(to.artist(x.id));
  else if (x.kind === 'Playlist') navigate(to.playlist(x.id));
  else navigate(to.album(x.id));
}

// A song played from search is its own context (Spotify): it plays alone,
// not with the other hits, and the server carries on from it.
export function playEntry(x: Pick<RecentSearch, 'kind' | 'id'>) {
  const source = x.kind === 'Song' ? { kind: 'tracks' as const, ids: [x.id] }
    : x.kind === 'Artist' ? { kind: 'artist' as const, id: x.id }
    : x.kind === 'Playlist' ? { kind: 'playlist' as const, id: x.id }
    : { kind: 'album' as const, id: x.id };
  void intents.play({ source }).catch(told);
}

/** Play on an artist card: their radio straight into the queue (Go to radio opens its page). */
export const playArtistRadio = (id: string) => void intents.play({ source: { kind: 'radio', seed: { kind: 'artist', id } } }).catch(told);

/** Opening or playing a result, any way it is done, records it under what was typed. */
export function actionsFor(query: string) {
  const picked = (hit: Hit) => { const entry = toRecent(query, hit); rememberSearch(entry); return entry; };
  return {
    open: (hit: Hit) => openEntry(picked(hit)),
    play: (hit: Hit) => playEntry(picked(hit)),
    radio: (artist: ArtistSummary) => { picked({ kind: 'Artist', item: artist }); playArtistRadio(artist.id); },
  };
}
export type HitActions = ReturnType<typeof actionsFor>;
