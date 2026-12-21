// Finds what a library lacks in the sources you rank: the first that has it
// wins. Pictures (album covers, artist portraits, wide artist backdrops), and
// who is on a song when its file names only the main artist.
//
//   Mooi          your own Mooi server, if you run one
//   MusicBrainz   the open music encyclopedia, with the Cover Art Archive
//                 for album covers
//   Deezer        album covers and artist portraits; free, no account
//   TheAudioDB    artist portraits and backdrops; free with the shared key
//
// Each source is asked politely: no faster than it allows.
import type { AlbumWanted, ArtistWanted, Host, Plugin, RecordingWanted } from '../../server/src/plugins/api.ts';

type Picture = Uint8Array | null;
interface Source {
  trackCredits?(recording: RecordingWanted): Promise<string[] | null>;
  albumCover?(album: AlbumWanted): Promise<Picture>;
  artistPicture?(artist: ArtistWanted): Promise<Picture>;
  artistBackdrop?(artist: ArtistWanted): Promise<Picture>;
}

/** Text folded for comparing: "Beyoncé", "BEYONCE" and "beyonce" are one. */
const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
const same = (a: unknown, b: string) => typeof a === 'string' && fold(a) === fold(b) && fold(b) !== '';

/** Lets calls to one service through no faster than every `ms`. */
function paced(ms: number) {
  let last = Promise.resolve();
  let at = 0;
  return () => {
    const turn = last.then(async () => {
      const wait = at + ms - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      at = Date.now();
    });
    last = turn.catch(() => {});
    return turn;
  };
}

/** What every source shares: asking for JSON and for a picture, with "not there" told apart from "could not ask". */
function asker(host: Host, name: string, gapMs: number) {
  const turn = paced(gapMs);
  return {
    async json(url: string, headers?: Record<string, string>): Promise<any> {
      await turn();
      const res = await host.fetch(url, headers ? { headers } : undefined);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`${name} answered ${res.status}`);
      return res.json();
    },
    /** A picture's bytes; null when there is none there, or what is there is too small to be one. */
    async picture(url: string): Promise<Picture> {
      await turn();
      const res = await host.fetch(url);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`${name} answered ${res.status}`);
      const bytes = await res.bytes();
      return bytes.length > 2000 ? bytes : null;
    },
  };
}

/** The names in a list of credited artists as Mooi and MusicBrainz give it. */
const names = (artists: unknown): string[] | null => {
  if (!Array.isArray(artists)) return null;
  const out = artists.map((a) => String(a?.name ?? a?.artist?.name ?? '').trim()).filter(Boolean);
  return out.length ? out : null;
};

function mooi(host: Host, base: string): Source {
  const ask = asker(host, 'Mooi', 0);
  const query = (o: Record<string, string | number | null>) =>
    new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v === null || v === '' ? [] : [[k, String(v)]])));
  return {
    trackCredits: async (r) => names((await ask.json(`${base}/v1/recordings/${encodeURIComponent(r.mbid)}`))?.artists),
    albumCover: (a) => ask.picture(`${base}/v1/pictures/album?${query({ artist: a.artist, title: a.title, year: a.year, mbid: a.mbid })}`),
    artistPicture: (a) => ask.picture(`${base}/v1/pictures/artist?${query({ name: a.name, mbid: a.mbid })}`),
    artistBackdrop: (a) => ask.picture(`${base}/v1/pictures/artist-backdrop?${query({ name: a.name, mbid: a.mbid })}`),
  };
}

function musicbrainz(host: Host): Source {
  // MusicBrainz asks for at most one request a second.
  const mb = asker(host, 'MusicBrainz', 1100);
  const covers = asker(host, 'the Cover Art Archive', 0);
  const quoted = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;
  return {
    trackCredits: async (r) => names((await mb.json(`https://musicbrainz.org/ws/2/recording/${encodeURIComponent(r.mbid)}?inc=artist-credits&fmt=json`, { accept: 'application/json' }))?.['artist-credit']),
    async albumCover(album) {
      const found = await mb.json(
        `https://musicbrainz.org/ws/2/release-group/?${new URLSearchParams({ query: `releasegroup:${quoted(album.title)} AND artist:${quoted(album.artist)}`, fmt: 'json', limit: '8' })}`,
        { accept: 'application/json' },
      );
      const groups: { id: string; title: string; 'artist-credit'?: { name: string }[] }[] = found?.['release-groups'] ?? [];
      const hit = groups.find((g) => same(g.title, album.title) && (g['artist-credit'] ?? []).some((c) => same(c.name, album.artist)));
      return hit ? covers.picture(`https://coverartarchive.org/release-group/${hit.id}/front-1200`) : null;
    },
  };
}

function deezer(host: Host): Source {
  const ask = asker(host, 'Deezer', 150);
  const search = async (kind: 'album' | 'artist', q: string): Promise<any[]> => {
    const found = await ask.json(`https://api.deezer.com/search/${kind}?${new URLSearchParams({ q, limit: '10' })}`);
    // Deezer says "too many requests" inside a 200.
    if (found?.error) throw new Error(`Deezer answered: ${found.error.message ?? found.error.type ?? 'an error'}`);
    return found?.data ?? [];
  };
  return {
    async albumCover(album) {
      const list = await search('album', `artist:"${album.artist}" album:"${album.title}"`);
      const hit = list.find((r) => same(r.title, album.title) && same(r.artist?.name, album.artist));
      const url = hit?.cover_xl || hit?.cover_big;
      return url ? ask.picture(url) : null;
    },
    async artistPicture(artist) {
      const list = (await search('artist', artist.name)).filter((r) => same(r.name, artist.name)).sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0));
      const url: string | undefined = list[0]?.picture_xl || list[0]?.picture_big;
      // An artist with no picture gets Deezer's grey silhouette, whose address has an empty name in it.
      return url && !url.includes('/artist//') ? ask.picture(url) : null;
    },
  };
}

function theaudiodb(host: Host, key: string): Source {
  // The shared free key allows a request every two seconds.
  const ask = asker(host, 'TheAudioDB', 2100);
  const artist = async (name: string) => {
    const found = await ask.json(`https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(key)}/search.php?${new URLSearchParams({ s: name })}`);
    return ((found?.artists ?? []) as any[]).find((a) => same(a.strArtist, name)) ?? null;
  };
  const first = async (a: any, fields: string[]): Promise<Picture> => {
    const url = fields.map((f) => a?.[f]).find((u) => typeof u === 'string' && /^https?:\/\//.test(u));
    return url ? ask.picture(url) : null;
  };
  return {
    artistPicture: async (a) => first(await artist(a.name), ['strArtistThumb']),
    artistBackdrop: async (a) => first(await artist(a.name), ['strArtistFanart', 'strArtistFanart2', 'strArtistFanart3']),
  };
}

export default {
  id: 'metadata',
  name: 'Metadata',
  description:
    'Finds album covers, artist pictures and artist backdrops the library lacks, in the sources you rank: ' +
    'your own Mooi server, MusicBrainz with the Cover Art Archive, Deezer and TheAudioDB.',
  version: '1.0.0',
  enabledByDefault: true,
  settings: [
    {
      key: 'sources', label: 'Sources', help: 'Asked from the top down; the first that has the picture wins.', type: 'order',
      options: [
        { value: 'mooi', label: 'Mooi', help: 'Needs the address of your Mooi server below.' },
        { value: 'musicbrainz', label: 'MusicBrainz and the Cover Art Archive', help: 'Album covers.' },
        { value: 'deezer', label: 'Deezer', help: 'Album covers and artist pictures.' },
        { value: 'theaudiodb', label: 'TheAudioDB', help: 'Artist pictures and backdrops.' },
      ],
      default: ['mooi', 'musicbrainz', 'deezer', 'theaudiodb'],
    },
    { key: 'mooi', label: 'Mooi server', help: 'Empty: not asked.', type: 'text', default: '', placeholder: 'http://mooi.example:8080' },
    { key: 'theaudiodbKey', label: 'TheAudioDB key', help: 'The shared free key works. Empty: not asked.', type: 'text', default: '123', maxLength: 64 },
  ],
  setup(host) {
    const mooiAt = host.setting('mooi').replace(/\/+$/, '');
    const key = host.setting('theaudiodbKey').trim();
    const all: Record<string, Source | null> = {
      mooi: mooiAt ? mooi(host, mooiAt) : null,
      musicbrainz: musicbrainz(host),
      deezer: deezer(host),
      theaudiodb: key ? theaudiodb(host, key) : null,
    };
    const ranked = host.setting<string[]>('sources').flatMap((name) => (all[name] ? [{ name, source: all[name] }] : []));

    /** Asks, in rank, the sources that can answer this. One that could not be asked does not stop the next; if none had it and one failed, say so. */
    const first = <K extends keyof Source>(kind: K) => {
      const able = ranked.filter((r) => r.source[kind]);
      if (!able.length) return undefined;
      type Found = Awaited<ReturnType<NonNullable<Source[K]>>>;
      return async (wanted: Parameters<NonNullable<Source[K]>>[0]): Promise<Found> => {
        let failed: Error | null = null;
        for (const { name, source } of able) {
          try {
            const found = await (source[kind] as (w: typeof wanted) => Promise<Found>)(wanted);
            if (found) return found;
          } catch (err) {
            failed ??= err as Error;
            host.log(`${name}: ${(err as Error).message}`);
          }
        }
        if (failed) throw failed;
        return null as Found;
      };
    };
    const [albumCover, artistPicture, artistBackdrop, trackCredits] = [first('albumCover'), first('artistPicture'), first('artistBackdrop'), first('trackCredits')];
    return { ...(albumCover && { albumCover }), ...(artistPicture && { artistPicture }), ...(artistBackdrop && { artistBackdrop }), ...(trackCredits && { trackCredits }) };
  },
} satisfies Plugin;
