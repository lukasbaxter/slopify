// Looks up the lyrics of songs that have none, in the sources you rank:
// the first that has them wins.
//
//   LRCLIB  a free community lyrics database (https://lrclib.net), or a
//           mirror of it that you name.
//   Mooi    your own Mooi server, if you run one.
//
// A source with no address is not asked.
import type { Host, LyricsFound, Plugin, SongWanted } from '../../server/src/plugins/api.ts';

type Source = (song: SongWanted) => Promise<LyricsFound | null>;

interface LrclibRecord {
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

const fromLrclib = (r: LrclibRecord): LyricsFound | null =>
  r.instrumental ? { instrumental: true } : r.syncedLyrics || r.plainLyrics ? { synced: r.syncedLyrics, plain: r.plainLyrics } : null;

/** JSON from a server: the answer, null for "not there", and an error for anything else, so an outage is not taken for "no lyrics". */
async function get(host: Host, name: string, url: string): Promise<unknown> {
  const res = await host.fetch(url);
  if (res.status === 200) return res.json();
  if (res.status === 404) return null;
  throw new Error(`${name} answered ${res.status}`);
}

/**
 * The lyrics timed for this recording: asked for by artist, title, album
 * and length; failing that, the search result nearest in length (within
 * three seconds), synced preferred.
 */
const lrclib = (host: Host, base: string): Source => async (song) => {
  const seconds = Math.round(song.durationMs / 1000);
  const exact = (await get(host, 'LRCLIB', `${base}/api/get?${new URLSearchParams({
    track_name: song.title, artist_name: song.artist, album_name: song.album, duration: String(seconds),
  })}`)) as LrclibRecord | null;
  if (exact) return fromLrclib(exact);

  const list = ((await get(host, 'LRCLIB', `${base}/api/search?${new URLSearchParams({ track_name: song.title, artist_name: song.artist })}`)) as LrclibRecord[] | null) ?? [];
  const near = list
    .filter((r) => Math.abs(r.duration - seconds) <= 3)
    .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || Math.abs(a.duration - seconds) - Math.abs(b.duration - seconds));
  return near[0] ? fromLrclib(near[0]) : null;
};

/** Mooi answers one question: the lyrics of this song, timed for a recording of this length. */
const mooi = (host: Host, base: string): Source => async (song) => {
  const found = (await get(host, 'Mooi', `${base}/v1/lyrics?${new URLSearchParams({
    title: song.title, artist: song.artist, album: song.album, duration: String(Math.round(song.durationMs / 1000)),
  })}`)) as { synced?: string | null; plain?: string | null; instrumental?: boolean } | null;
  if (!found) return null;
  if (found.instrumental) return { instrumental: true };
  return found.synced || found.plain ? { synced: found.synced ?? null, plain: found.plain ?? null } : null;
};

export default {
  id: 'lyrics',
  name: 'Lyrics',
  description: 'Looks up lyrics for songs that have none, in the sources you rank: LRCLIB (a free community database) and your own Mooi server.',
  version: '1.0.0',
  enabledByDefault: true,
  settings: [
    {
      key: 'sources', label: 'Sources', help: 'Asked from the top down; the first that has the lyrics wins.', type: 'order',
      options: [
        { value: 'lrclib', label: 'LRCLIB' },
        { value: 'mooi', label: 'Mooi', help: 'Needs the address of your Mooi server below.' },
      ],
      default: ['mooi', 'lrclib'],
    },
    { key: 'lrclib', label: 'LRCLIB server', help: 'Empty: not asked.', type: 'text', default: 'https://lrclib.net', placeholder: 'https://lrclib.net' },
    { key: 'mooi', label: 'Mooi server', help: 'Empty: not asked.', type: 'text', default: '', placeholder: 'http://mooi.example:8080' },
  ],
  setup(host) {
    const address = (key: string) => host.setting(key).replace(/\/+$/, '');
    const all: Record<string, Source | null> = {
      lrclib: address('lrclib') ? lrclib(host, address('lrclib')) : null,
      mooi: address('mooi') ? mooi(host, address('mooi')) : null,
    };
    const ranked = host.setting<string[]>('sources').flatMap((name) => (all[name] ? [{ name, ask: all[name] }] : []));
    if (!ranked.length) return {};
    return {
      async lyrics(song) {
        // A source that could not be asked does not stop the next one; if none had it and one failed, say so.
        let failed: Error | null = null;
        for (const source of ranked) {
          try {
            const found = await source.ask(song);
            if (found) return found;
          } catch (err) {
            failed ??= err as Error;
            host.log(`${source.name}: ${(err as Error).message}`);
          }
        }
        if (failed) throw failed;
        return null;
      },
    };
  },
} satisfies Plugin;
