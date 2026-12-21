import type { AlbumSummary } from '@slopify/contract';
import { N_ } from '../../lib/i18n.ts';

export type ReleaseType = 'Album' | 'Single' | 'EP' | 'Compilation';

// Spotify's rule of thumb for a release with no declared type: up to three
// tracks (under 30 min) is a single, up to six an EP, otherwise an album.
export function releaseType(album: Pick<AlbumSummary, 'title' | 'artist' | 'trackCount' | 'durationMs'>): ReleaseType {
  const n = album.trackCount;
  const mins = album.durationMs / 60_000;
  if (/various artists/i.test(album.artist.name)) return N_('Compilation') as ReleaseType;
  if (/\b(EP)\b\s*$|\s[-–]\s*EP\s*$/i.test(album.title)) return N_('EP') as ReleaseType;
  if (/\s[-–]\s*Single\s*$|\(single\)$/i.test(album.title)) return N_('Single') as ReleaseType;
  if (n && n <= 3 && (!mins || mins < 30)) return N_('Single') as ReleaseType;
  if (n && n <= 6 && (!mins || mins < 30)) return N_('EP') as ReleaseType;
  return N_('Album') as ReleaseType;
}
