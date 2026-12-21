// Lyrics from an LRCLIB server (https://lrclib.net, or a mirror of it).
import { isSynced, parseLrc } from './lrc.ts';
import type { Found, LyricsProvider, Wanted } from './lyrics.ts';

interface Record_ {
  trackName: string;
  artistName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export type FetchJson = (url: string, headers: Record<string, string>) => Promise<{ status: number; json: () => Promise<unknown> }>;

const defaultFetch: FetchJson = (url, headers) => fetch(url, { headers, signal: AbortSignal.timeout(10_000) });

export class Lrclib implements LyricsProvider {
  readonly name = 'lrclib';
  private readonly base: string;
  private readonly agent: string;
  private readonly fetchJson: FetchJson;

  constructor(base: string, agent: string, fetchJson: FetchJson = defaultFetch) {
    this.base = base.replace(/\/+$/, '');
    this.agent = agent;
    this.fetchJson = fetchJson;
  }

  /**
   * The answer timed for this recording: asked for by artist, title, album
   * and length; failing that, the search result nearest in length (within
   * three seconds), synced preferred. Throws when the server did not really
   * answer, so an outage is not remembered as "this song has no lyrics".
   */
  async find(t: Wanted): Promise<Found | null> {
    const seconds = Math.round(t.durationMs / 1000);
    const get = async (path: string, query: Record<string, string>): Promise<unknown> => {
      const res = await this.fetchJson(`${this.base}${path}?${new URLSearchParams(query)}`, { 'user-agent': this.agent });
      if (res.status === 200) return res.json();
      if (res.status === 404) return null;
      throw new Error(`lrclib answered ${res.status}`);
    };
    const exact = (await get('/api/get', {
      track_name: t.title, artist_name: t.artist, album_name: t.album, duration: String(seconds),
    })) as Record_ | null;
    if (exact) return toFound(exact);

    const list = ((await get('/api/search', { track_name: t.title, artist_name: t.artist })) as Record_[] | null) ?? [];
    const near = list
      .filter((r) => Math.abs(r.duration - seconds) <= 3)
      .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || Math.abs(a.duration - seconds) - Math.abs(b.duration - seconds));
    return near[0] ? toFound(near[0]) : null;
  }
}

function toFound(r: Record_): Found | null {
  if (r.instrumental) return { kind: 'instrumental', lines: [] };
  const lines = parseLrc(r.syncedLyrics || r.plainLyrics || '').filter((l) => l.text || l.startMs !== null);
  if (!lines.some((l) => l.text)) return null;
  return { kind: isSynced(lines) ? 'synced' : 'plain', lines };
}
