// Lidarr's API, as far as Sounbarr needs it (https://lidarr.audio/docs/api).
import type { Host } from '../../server/src/plugins/api.ts';
import { ask, trimmed } from './http.ts';

export interface Artist { id: number; artistName: string; path?: string; foreignArtistId: string }
export interface Album {
  id: number; title: string; releaseDate?: string; monitored: boolean; foreignAlbumId: string; artistId: number; artist: Artist;
  statistics?: { trackFileCount: number; totalTrackCount: number; trackCount: number };
}
export interface Track { title: string; duration: number; absoluteTrackNumber: number; trackNumber: string; mediumNumber: number }
export interface Command { id: number; status: string; result?: string; message?: string }
interface Page<T> { page: number; totalRecords: number; records: T[] }
interface Profile { id: number; name: string }
export interface RootFolder { path: string; accessible: boolean; defaultQualityProfileId?: number; defaultMetadataProfileId?: number }

export type Lidarr = ReturnType<typeof lidarr>;

export function lidarr(host: Host) {
  const base = trimmed(host.setting('lidarrUrl'));
  const key = host.setting('lidarrKey').trim();
  const api = <T>(method: string, path: string, body?: unknown, timeoutMs?: number) =>
    ask<T>(host, 'Lidarr', base, `/api/v1${path}`, key, { method, body, ...(timeoutMs && { timeoutMs }) });
  return {
    ready: Boolean(base && key),
    version: async () => (await api<{ version: string }>('GET', '/system/status')).version,
    roots: () => api<RootFolder[]>('GET', '/rootfolder'),
    qualityProfiles: () => api<Profile[]>('GET', '/qualityprofile'),
    metadataProfiles: () => api<Profile[]>('GET', '/metadataprofile'),
    /** Albums Lidarr monitors that have no files, or not all of them. Newest release first. */
    wanted: (page: number, size: number) =>
      api<Page<Album>>('GET', `/wanted/missing?page=${page}&pageSize=${size}&includeArtist=true&monitored=true&sortKey=releaseDate&sortDirection=descending`, undefined, 60_000),
    /** The albums Lidarr is fetching itself, from its own indexers. */
    async fetching(): Promise<Set<number>> {
      const q = await api<Page<{ albumId?: number }>>('GET', '/queue?page=1&pageSize=1000');
      return new Set(q.records.flatMap((r) => (r.albumId ? [r.albumId] : [])));
    },
    album: (id: number) => api<Album>('GET', `/album/${id}`),
    tracks: (albumId: number) => api<Track[]>('GET', `/track?albumId=${albumId}`),
    find: (words: string) => api<(Album & { [k: string]: unknown })[]>('GET', `/album/lookup?term=${encodeURIComponent(words)}`, undefined, 60_000),
    add: (album: unknown) => api<Album>('POST', '/album', album, 60_000),
    monitor: (id: number) => api<unknown>('PUT', '/album/monitor', { albumIds: [id], monitored: true }, 60_000),
    /** Tells Lidarr to import a finished download. `path` is as Lidarr sees it. */
    importFolder: (path: string) => api<Command>('POST', '/command', { name: 'DownloadedAlbumsScan', path, importMode: 'Move' }),
    command: (id: number) => api<Command>('GET', `/command/${id}`),
    /** Whether Lidarr sees this folder: it must be listed in the folder above it. */
    async sees(path: string): Promise<boolean> {
      const clean = trimmed(path);
      const slash = clean.includes('/') ? '/' : '\\';
      const above = clean.slice(0, clean.lastIndexOf(slash) + 1) || slash;
      const got = await api<{ directories?: { path: string }[] }>('GET', `/filesystem?path=${encodeURIComponent(above)}&includeFiles=false`);
      return (got.directories ?? []).some((d) => trimmed(d.path) === clean);
    },
    /** Why Lidarr will not import what is in a folder, in its own words. */
    async refusals(path: string): Promise<string[]> {
      const files = await api<{ rejections?: { reason: string }[] }[]>('GET', `/manualimport?folder=${encodeURIComponent(path)}&filterExistingFiles=true`, undefined, 60_000);
      return [...new Set(files.flatMap((f) => (f.rejections ?? []).map((r) => r.reason)))];
    },
  };
}
