// The plugin that comes switched on: answers from free, open services that
// need no account. So far: lyrics from LRCLIB (https://lrclib.net), a
// community lyrics database. Each service can be pointed elsewhere (a
// mirror of your own) or left empty to not be asked.
import type { Host, LyricsFound, Plugin, SongWanted } from '../../server/src/plugins/api.ts';

interface LrclibRecord {
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

const found = (r: LrclibRecord): LyricsFound | null =>
  r.instrumental ? { instrumental: true } : r.syncedLyrics || r.plainLyrics ? { synced: r.syncedLyrics, plain: r.plainLyrics } : null;

/**
 * The lyrics timed for this recording: asked for by artist, title, album
 * and length; failing that, the search result nearest in length (within
 * three seconds), synced preferred. Throws when the server did not really
 * answer, so an outage is not remembered as "this song has no lyrics".
 */
async function lrclib(host: Host, base: string, song: SongWanted): Promise<LyricsFound | null> {
  const seconds = Math.round(song.durationMs / 1000);
  const get = async (path: string, query: Record<string, string>): Promise<unknown> => {
    const res = await host.fetch(`${base}${path}?${new URLSearchParams(query)}`);
    if (res.status === 200) return res.json();
    if (res.status === 404) return null;
    throw new Error(`LRCLIB answered ${res.status}`);
  };
  const exact = (await get('/api/get', {
    track_name: song.title, artist_name: song.artist, album_name: song.album, duration: String(seconds),
  })) as LrclibRecord | null;
  if (exact) return found(exact);

  const list = ((await get('/api/search', { track_name: song.title, artist_name: song.artist })) as LrclibRecord[] | null) ?? [];
  const near = list
    .filter((r) => Math.abs(r.duration - seconds) <= 3)
    .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || Math.abs(a.duration - seconds) - Math.abs(b.duration - seconds));
  return near[0] ? found(near[0]) : null;
}

export default {
  id: 'open',
  name: 'Open sources',
  description: 'Lyrics from LRCLIB, a free community database. Asks lrclib.net (or the server you name) for songs that have none.',
  version: '1.0.0',
  enabledByDefault: true,
  settings: [
    { key: 'lrclib', label: 'LRCLIB server', help: 'Empty: lyrics are not looked up.', type: 'text', default: 'https://lrclib.net', placeholder: 'https://lrclib.net' },
  ],
  setup(host) {
    const base = host.setting('lrclib').replace(/\/+$/, '');
    return {
      ...(base && { lyrics: (song: SongWanted) => lrclib(host, base, song) }),
    };
  },
} satisfies Plugin;
