// The mixes on Home: a Daily Mix around each of the listener's most played
// artists, a mix for each genre, decade and season, and "This Is" lists.
// Each is put together when first asked for and stays the same for the
// listener's day. A Daily Mix may be picked by a plugin (see mixer.ts);
// the rest are the server's own.
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { GENRES, type Genres, OTHER } from '../library/genres.ts';
import { baseTitle, type Candidate, type Mixer, ODD_TAKE } from './mixer.ts';

export const DAILY_SIZE = 100;
const THEME_SIZE = 50;
const THIS_IS_SIZE = 40;
/** A mix with fewer songs than this is not offered. */
const MIN_SONGS = 10;
const KEPT_DAYS = 30;
const DAY = 86_400_000;
/** "Lately", for what the listener plays most. */
const LATELY = 180 * DAY;
const NOT_AN_ARTIST = new Set(['various artists', 'various', 'unknown artist', '']);

/** Live and demo versions, as noted in brackets. */
const LIVE_OR_DEMO = /[([][^)\]]*\b(live|demo)\b[^)\]]*[)\]]/i;
/** "Holiday" alone is not Christmas (there are songs about a holiday). */
const CHRISTMAS = /christmas|xmas|\bnoel\b|santa claus|jingle bell|silent night|let it snow|winter wonderland|feliz navidad|rudolph|sleigh ride|deck the halls|mistletoe/i;

export type MixKind = 'daily' | 'genre' | 'decade' | 'season' | 'artist';
export interface MixInfo {
  id: string; kind: MixKind; title: string; description: string;
  art: string | null; artists: string[]; count: number; day: string;
}

interface Theme {
  id: string; kind: MixKind; title: string; description: string;
  /** SQL over `t`, and its parameters. */
  where: string; params: (string | number)[];
  /** Further sifting that SQL cannot do. */
  fits?: (c: Candidate) => boolean;
  /** How many songs one artist may have in it. */
  perArtist: number;
}

/** In season between `from` and `to` (month-day). A song fits when one of the words is in its title or its album's. */
const SEASONS: { id: string; title: string; description: string; from: string; to: string; words: string[] }[] = [
  { id: 'christmas', title: 'Christmas', description: 'Songs for the season', from: '11-15', to: '12-26',
    words: ['christmas', 'xmas', 'noel', 'santa claus', 'jingle bell', 'silent night', 'let it snow', 'winter wonderland', 'feliz navidad', 'rudolph', 'sleigh ride', 'deck the halls', 'mistletoe'] },
  { id: 'halloween', title: 'Halloween', description: 'Something wicked', from: '10-01', to: '10-31',
    words: ['halloween', 'monster', 'ghost', 'zombie', 'vampire', 'haunted', 'thriller', 'witch', 'spooky', 'werewolf', 'nightmare'] },
  { id: 'summer', title: 'Summer', description: 'Sun, sea and long evenings', from: '06-01', to: '08-31',
    words: ['summer', 'sunshine', 'beach', 'surf', ' sun', 'island', 'california', 'holiday', 'vacation'] },
];

const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

export class Mixes {
  private readonly db: Db;
  private readonly mixer: Mixer;
  private readonly genres: Genres;
  private readonly now: () => number;
  private readonly random: () => number;
  /** Mixes being put together now: a second ask for the same one waits for the first. */
  private readonly making = new Map<string, Promise<(MixInfo & { trackIds: string[] }) | null>>();

  constructor(deps: { db: Db; mixer: Mixer; genres: Genres; now: () => number; random?: () => number }) {
    this.db = deps.db;
    this.mixer = deps.mixer;
    this.genres = deps.genres;
    this.now = deps.now;
    this.random = deps.random ?? Math.random;
  }

  /** The listener's date. `tzOffset`: minutes behind UTC, as a browser gives it. */
  day(tzOffset: number): string {
    return new Date(this.now() - tzOffset * 60_000).toISOString().slice(0, 10);
  }

  // --- what there is to mix ------------------------------------------------------

  private theme(id: string, day: string): Theme | null {
    const [kind, ...rest] = id.split(':');
    const key = rest.join(':');
    if (kind === 'genre' && GENRES.includes(key) && key !== OTHER) {
      this.genres.ensure();
      return {
        id, kind, title: `${key} Mix`, description: `${key} you know and ${key.toLowerCase()} you might not`,
        where: 't.album_id IN (SELECT id FROM albums WHERE genre = ?)', params: [key],
        fits: (c) => !CHRISTMAS.test(c.title), perArtist: 4,
      };
    }
    if (kind === 'decade' && /^(19|20)\d0$/.test(key)) {
      const from = Number(key);
      return {
        id, kind, title: `${key.slice(2)}s Mix`, description: `From ${from} to ${from + 9}`,
        where: 't.year BETWEEN ? AND ?', params: [from, from + 9], fits: (c) => !CHRISTMAS.test(c.title), perArtist: 4,
      };
    }
    if (kind === 'season') {
      const season = SEASONS.find((s) => s.id === key);
      if (!season || day.slice(5) < season.from || day.slice(5) > season.to) return null;
      const like = season.words.map(() => "(t.title LIKE ? OR t.album_id IN (SELECT id FROM albums WHERE title LIKE ?))").join(' OR ');
      return {
        id, kind, title: season.title, description: season.description,
        where: `(${like})`, params: season.words.flatMap((w) => [`%${w}%`, `%${w}%`]),
        // Seasonal music comes by the album: one artist may fill more of it.
        perArtist: 10,
      };
    }
    return null;
  }

  private artistName(id: string): string | null {
    return this.db.get<{ name: string }>('SELECT name FROM artists WHERE id = ?', id)?.name ?? null;
  }

  /** The artists the listener plays most (by the first one credited on each song), lately, then ever. */
  topArtists(userId: string, n: number): { id: string; name: string; art: string | null }[] {
    const found = new Map<string, { id: string; name: string; art: string | null }>();
    for (const since of [this.now() - LATELY, 0]) {
      if (found.size >= n) break;
      const rows = this.db.all<{ id: string; name: string; art: string | null }>(
        `SELECT a.id, a.name, a.art FROM (
           SELECT (SELECT ta.artist_id FROM track_artists ta WHERE ta.track_id = p.track_id ORDER BY ta.position LIMIT 1) AS artist, COUNT(*) AS n
           FROM plays p WHERE p.user_id = ? AND p.played_at > ? GROUP BY artist) top
         JOIN artists a ON a.id = top.artist ORDER BY top.n DESC, a.name LIMIT ?`,
        userId, since, n * 2,
      );
      for (const row of rows) if (found.size < n && !NOT_AN_ARTIST.has(row.name.toLowerCase())) found.set(row.id, row);
    }
    return [...found.values()];
  }

  /** The broad genres the listener plays most, lately; ever, when that is fewer than three. */
  topGenres(userId: string, n: number): string[] {
    this.genres.ensure();
    for (const since of [this.now() - LATELY, 0]) {
      const rows = this.db.all<{ genre: string }>(
        `SELECT al.genre FROM plays p JOIN tracks t ON t.id = p.track_id JOIN albums al ON al.id = t.album_id
         WHERE p.user_id = ? AND p.played_at > ? AND al.genre != ? GROUP BY al.genre ORDER BY COUNT(*) DESC, al.genre LIMIT ?`,
        userId, since, OTHER, n,
      );
      if (rows.length >= 3 || since === 0) return rows.map((r) => r.genre);
    }
    return [];
  }

  // --- putting one together ------------------------------------------------------

  /** A weighted draw without putting back: heavier ones tend to come first. */
  private drawn<T>(items: T[], weight: (item: T) => number): T[] {
    return items
      .map((item) => ({ item, key: -Math.log(1 - this.random()) / Math.max(weight(item), 1e-6) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);
  }

  private everyonesPlays(ids: string[]): Map<string, number> {
    if (!ids.length) return new Map();
    return new Map(
      this.db.all<{ id: string; n: number }>(`SELECT track_id AS id, COUNT(*) AS n FROM plays WHERE track_id IN (${marks(ids.length)}) GROUP BY track_id`, ...ids)
        .map((r) => [r.id, r.n]),
    );
  }

  /**
   * A themed mix: about two songs in five are ones the listener has played
   * or liked, the rest are ones they have not, favouring what others here
   * play. No artist too often, no song in two versions.
   */
  private buildTheme(userId: string, theme: Theme): string[] {
    const ok = (c: Candidate) => !ODD_TAKE.test(c.title) && !LIVE_OR_DEMO.test(c.title) && (!theme.fits || theme.fits(c));
    const mine = this.drawn(this.mixer.known(userId, theme.where, theme.params).filter(ok), (c) => c.plays + (c.liked ? 6 : 0));
    const knownIds = new Set(mine.map((c) => c.id));
    const sample = this.mixer.candidates(userId, theme.where, theme.params, 400).filter((c) => ok(c) && !knownIds.has(c.id));
    const popular = this.everyonesPlays(sample.map((c) => c.id));
    const fresh = this.drawn(sample, (c) => 1 + Math.min(popular.get(c.id) ?? 0, 30));

    const out: string[] = [];
    const perArtist = new Map<string, number>();
    const titles = new Set<string>();
    let lastArtist: string | null = null;
    const take = (queue: Candidate[]): boolean => {
      // The next that fits; one by another artist than the last, where there is one.
      let fallback = -1;
      let at = -1;
      for (let i = 0; i < queue.length; i++) {
        const c = queue[i]!;
        const artist = c.artistId ?? '';
        if (titles.has(`${artist}|${baseTitle(c.title)}`) || (perArtist.get(artist) ?? 0) >= theme.perArtist) continue;
        if (artist !== lastArtist) {
          at = i;
          break;
        }
        if (fallback < 0) fallback = i;
      }
      if (at < 0) at = fallback;
      if (at < 0) return false;
      const [c] = queue.splice(at, 1) as [Candidate];
      const artist = c.artistId ?? '';
      titles.add(`${artist}|${baseTitle(c.title)}`);
      perArtist.set(artist, (perArtist.get(artist) ?? 0) + 1);
      lastArtist = artist;
      out.push(c.id);
      return true;
    };
    while (out.length < THEME_SIZE) {
      const wantMine = out.length % 5 === 1 || out.length % 5 === 3;
      if (!take(wantMine ? mine : fresh) && !take(wantMine ? fresh : mine)) break;
    }
    return out.length >= MIN_SONGS ? out : [];
  }

  /** "This Is": an artist's songs, the ones played most here first, the listener's own favourites counting double. */
  private buildThisIs(userId: string, artistId: string): string[] {
    const songs = this.mixer.candidates(userId, 't.id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)', [artistId], 600)
      .filter((c) => !ODD_TAKE.test(c.title) && !LIVE_OR_DEMO.test(c.title));
    const popular = this.everyonesPlays(songs.map((c) => c.id));
    const score = (c: Candidate) => (popular.get(c.id) ?? 0) + 2 * c.plays + (c.liked ? 10 : 0);
    const titles = new Set<string>();
    const out: string[] = [];
    for (const c of songs.sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title))) {
      if (titles.has(baseTitle(c.title))) continue;
      titles.add(baseTitle(c.title));
      out.push(c.id);
      if (out.length >= THIS_IS_SIZE) break;
    }
    return out.length >= MIN_SONGS ? out : [];
  }

  /** What a mix is and how to build it, or null when there is no such mix (today). */
  private recipe(userId: string, id: string, day: string): { kind: MixKind; title: string; description: string; build: () => string[] | Promise<string[]>; artistId?: string } | null {
    const [kind, ...rest] = id.split(':');
    const key = rest.join(':');
    if (kind === 'daily' || kind === 'artist') {
      const name = this.artistName(key);
      if (!name) return null;
      return kind === 'daily'
        ? { kind, title: `${name} Mix`, description: `${name} and what goes with them`, artistId: key, build: () => this.mixer.artistMixAsked(userId, key, DAILY_SIZE, day) }
        : { kind, title: `This Is ${name}`, description: 'The essentials', artistId: key, build: () => this.buildThisIs(userId, key) };
    }
    const theme = this.theme(id, day);
    return theme && { kind: theme.kind, title: theme.title, description: theme.description, build: () => this.buildTheme(userId, theme) };
  }

  /**
   * A mix's songs: as kept for today, or put together now. Songs since
   * hidden or gone are left out. Null when there is no such mix or too
   * little music for it.
   */
  get(userId: string, id: string, tzOffset: number): Promise<(MixInfo & { trackIds: string[] }) | null> {
    const day = this.day(tzOffset);
    const key = `${userId}|${id}|${day}`;
    let job = this.making.get(key);
    if (!job) {
      job = this.put(userId, id, day).finally(() => this.making.delete(key));
      this.making.set(key, job);
    }
    return job;
  }

  private async put(userId: string, id: string, day: string): Promise<(MixInfo & { trackIds: string[] }) | null> {
    const recipe = this.recipe(userId, id, day);
    if (!recipe) return null;
    const kept = this.db.get<{ day: string; track_ids: string }>('SELECT day, track_ids FROM mixes WHERE user_id = ? AND mix_id = ?', userId, id);
    let trackIds: string[] = [];
    // A kept day later than today is the same listener having flown west: still today's.
    if (kept && kept.day >= day) {
      const ids = JSON.parse(kept.track_ids) as string[];
      const hidden = this.mixer.hidden(userId);
      const present = new Set<string>();
      for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        for (const r of this.db.all<{ id: string }>(`SELECT id FROM tracks WHERE missing_since IS NULL AND id IN (${marks(part.length)})`, ...part)) present.add(r.id);
      }
      trackIds = ids.filter((t) => present.has(t) && !hidden.has(t));
    }
    if (!kept || kept.day < day || (kept.track_ids !== '[]' && trackIds.length < MIN_SONGS)) {
      trackIds = await recipe.build();
      this.db.run(
        `INSERT INTO mixes (user_id, mix_id, day, track_ids, made_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, mix_id) DO UPDATE SET day = excluded.day, track_ids = excluded.track_ids, made_at = excluded.made_at`,
        userId, id, day, JSON.stringify(trackIds), this.now(),
      );
      this.db.run('DELETE FROM mixes WHERE made_at < ?', this.now() - KEPT_DAYS * DAY);
    }
    if (!trackIds.length) return null;
    return { id, kind: recipe.kind, title: recipe.title, description: recipe.description, day, count: trackIds.length, trackIds, ...this.face(trackIds, recipe.artistId) };
  }

  /** The picture and the first three artists of a mix. */
  private face(trackIds: string[], artistId?: string): { art: string | null; artists: string[] } {
    const first = trackIds.slice(0, 12);
    const rows = this.db.all<{ id: string; name: string | null; art: string | null }>(
      `SELECT t.id, (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS name,
              COALESCE(t.art, al.art) AS art
       FROM tracks t JOIN albums al ON al.id = t.album_id WHERE t.id IN (${marks(first.length)})`,
      ...first,
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const inOrder = first.map((id) => byId.get(id)).filter((r) => r !== undefined);
    const own = artistId ? this.db.get<{ art: string | null }>('SELECT art FROM artists WHERE id = ?', artistId)?.art : null;
    return {
      art: own ?? inOrder.find((r) => r.art)?.art ?? null,
      artists: [...new Set(inOrder.map((r) => r.name).filter((n): n is string => !!n))].slice(0, 3),
    };
  }

  private async list(userId: string, ids: string[], tzOffset: number): Promise<MixInfo[]> {
    // All at once: a mix that waits for a plugin does not hold up the others.
    const mixes = await Promise.all(ids.map((id) => this.get(userId, id, tzOffset)));
    return mixes.flatMap((mix) => {
      if (!mix) return [];
      const { trackIds: _, ...info } = mix;
      return [info];
    });
  }

  /** A Daily Mix for each of the eight artists the listener plays most. Nothing for an account that has played nothing. */
  stations(userId: string, tzOffset: number): Promise<MixInfo[]> {
    return this.list(userId, this.topArtists(userId, 8).map((a) => `daily:${a.id}`), tzOffset);
  }

  /** A mix for each of the six genres the listener plays most. */
  topMixes(userId: string, tzOffset: number): Promise<MixInfo[]> {
    return this.list(userId, this.topGenres(userId, 6).map((g) => `genre:${g}`), tzOffset);
  }

  /**
   * Everything made for the listener: what is in season, "This Is" for
   * their six top artists, every genre with enough music (the largest
   * first), every decade.
   */
  made(userId: string, tzOffset: number): Promise<MixInfo[]> {
    const genres = this.genres.list().filter((g) => g.name !== OTHER).sort((a, b) => b.tracks - a.tracks).map((g) => `genre:${g.name}`);
    const span = this.db.get<{ first: number | null; last: number | null }>(
      'SELECT MIN(year) AS first, MAX(year) AS last FROM tracks WHERE missing_since IS NULL AND year BETWEEN 1900 AND 2099')!;
    const decades: string[] = [];
    if (span.first !== null && span.last !== null) {
      for (let d = Math.floor(span.last / 10) * 10; d >= Math.floor(span.first / 10) * 10; d -= 10) decades.push(`decade:${d}`);
    }
    return this.list(userId, [
      ...SEASONS.map((s) => `season:${s.id}`),
      ...this.topArtists(userId, 6).map((a) => `artist:${a.id}`),
      ...genres,
      ...decades,
    ], tzOffset);
  }

  /** One mix with its songs. Throws when there is none. */
  async one(userId: string, id: string, tzOffset: number) {
    const mix = await this.get(userId, id, tzOffset);
    if (!mix) throw notFound('mix');
    return mix;
  }
}
