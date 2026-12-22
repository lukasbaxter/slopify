// Picks songs: what plays after the queue ends, what smart shuffle mixes
// in, and radio stations. Everything here works from the library and the
// listener's own history alone: who is credited with whom, which genres
// the files are tagged with, what was played and liked.
//
// A plugin may know better (one that has listened to the songs, say). The
// methods that return a promise ask one first (pickers.ts) and use these
// rules when none answers; the others are the rules alone, at once.
//
// A song the listener has hidden is never picked.
import crypto from 'node:crypto';
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import type { Pickers } from './pickers.ts';

export type SeedKind = 'track' | 'artist' | 'album' | 'playlist';
export interface Seed { kind: SeedKind; id: string }

export const RADIO_SIZE = 50;
const RADIO_FRESH_MS = 24 * 3_600_000;
const RADIO_KEPT_MS = 30 * 24 * 3_600_000;
/** What played this recently is not picked again by autoplay. */
const RECENT_MS = 3 * 3_600_000;
/** Versions nobody wants mixed in unless they are what was asked for. */
export const ODD_TAKE = /\b(instrumental|karaoke|a cappella|acapella|sped up|slowed|nightcore|skit|interlude|commentary)\b/i;

export interface Candidate { id: string; title: string; artistId: string | null; plays: number; liked: number }

const FIRST_ARTIST = '(SELECT ta.artist_id FROM track_artists ta WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1)';

/** A song's title without what is in brackets or after a dash: "Song (Live)" and "Song - Remastered" are "song". */
export const baseTitle = (title: string) =>
  title.replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s+-\s+.*$/, '').trim().toLowerCase() || title.trim().toLowerCase();

const marks = (n: number) => Array.from({ length: n }, () => '?').join(',');

export class Mixer {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly random: () => number;
  /** Related artists are the same for an hour: working them out reads a lot of the library. */
  private readonly relatedCache = new Map<string, { at: number; ids: string[] }>();
  private readonly pickers: Pickers | null;

  constructor(deps: { db: Db; now: () => number; random?: () => number; pickers?: Pickers }) {
    this.db = deps.db;
    this.pickers = deps.pickers ?? null;
    this.now = deps.now;
    this.random = deps.random ?? Math.random;
  }

  private shuffled<T>(list: T[]): T[] {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }

  hidden(userId: string): Set<string> {
    return new Set(this.db.all<{ id: string }>('SELECT track_id AS id FROM track_dislikes WHERE user_id = ?', userId).map((r) => r.id));
  }

  /**
   * Songs as candidates, with what the listener thinks of each: a random
   * `limit` of those that fit `where` (SQL over `t`), in random order.
   * The pick is made first and the details looked up for the picked only,
   * so that a large library is not read through for a handful of songs.
   */
  candidates(userId: string, where: string, params: (string | number)[], limit: number): Candidate[] {
    return this.shuffled(
      this.db.all<Candidate>(
        `SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId,
                (SELECT COUNT(*) FROM plays p WHERE p.user_id = ? AND p.track_id = t.id) AS plays,
                EXISTS (SELECT 1 FROM track_likes l WHERE l.user_id = ? AND l.track_id = t.id) AS liked
         FROM tracks t
         WHERE t.num IN (
           SELECT t.num FROM tracks t
           WHERE t.missing_since IS NULL AND t.duplicate_of IS NULL AND ${where}
             AND NOT EXISTS (SELECT 1 FROM track_dislikes d WHERE d.user_id = ? AND d.track_id = t.id)
           ORDER BY random() LIMIT ?)`,
        userId, userId, ...params, userId, limit,
      ),
    );
  }

  /**
   * The songs that fit `where` which the listener has played or liked: all
   * of them, with how often.
   */
  known(userId: string, where: string, params: (string | number)[]): Candidate[] {
    return this.db.all<Candidate>(
      `SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId,
              (SELECT COUNT(*) FROM plays p WHERE p.user_id = ? AND p.track_id = t.id) AS plays,
              EXISTS (SELECT 1 FROM track_likes l WHERE l.user_id = ? AND l.track_id = t.id) AS liked
       FROM tracks t
       WHERE t.id IN (SELECT track_id FROM plays WHERE user_id = ? UNION SELECT track_id FROM track_likes WHERE user_id = ?)
         AND t.missing_since IS NULL AND ${where}
         AND NOT EXISTS (SELECT 1 FROM track_dislikes d WHERE d.user_id = ? AND d.track_id = t.id)`,
      userId, userId, userId, userId, ...params, userId,
    );
  }

  /** A hundred songs around an artist, as for a station but longer: for the Daily Mix. */
  artistMix(userId: string, artistId: string, size: number): string[] {
    return this.buildRadio(userId, { kind: 'artist', id: artistId }, [], size);
  }

  /**
   * The same, with a plugin picking what goes around the artist's own
   * songs, when one does: it is told the artist's songs this listener plays
   * most (a different handful most days, the same all day) and which
   * artists the library says are near.
   */
  async artistMixAsked(userId: string, artistId: string, size: number, day: string): Promise<string[]> {
    const name = this.pickers?.can('artistMix') ? this.db.get<{ name: string }>('SELECT name FROM artists WHERE id = ?', artistId)?.name : undefined;
    if (name === undefined) return this.artistMix(userId, artistId, size);
    const mine = this.db.all<{ id: string }>(
      `SELECT p.track_id AS id FROM plays p JOIN track_artists ta ON ta.track_id = p.track_id
       WHERE p.user_id = ? AND ta.artist_id = ? GROUP BY p.track_id ORDER BY COUNT(*) DESC LIMIT 12`, userId, artistId);
    const pool = mine.length ? mine : this.db.all<{ id: string }>(
      'SELECT t.id FROM tracks t JOIN track_artists ta ON ta.track_id = t.id WHERE ta.artist_id = ? AND t.missing_since IS NULL LIMIT 200', artistId);
    const rank = (id: string) => crypto.createHash('sha1').update(`${day}|${id}`).digest().readUInt32BE(0);
    const songs = pool.map((r) => r.id).sort((a, b) => rank(a) - rank(b)).slice(0, 5);
    const related = this.related(artistId, 30);
    const near: Record<string, number> = { [artistId]: 1 };
    related.forEach((id, i) => { near[id] = 1 - (0.5 * (i + 1)) / Math.max(related.length, 20); });
    const picked = await this.pickers!.artistMix(userId, { artist: { id: artistId, name }, songs, near, day }, size, new Set(songs));
    return this.buildRadio(userId, { kind: 'artist', id: artistId }, [], size, picked?.ids);
  }

  /**
   * Songs that go with a song: "more like this". A plugin's, when one
   * answers (`by` names it); else the rules' (`by` is null).
   */
  async similar(userId: string, trackId: string, n: number): Promise<{ trackIds: string[]; by: string | null }> {
    if (!this.db.get('SELECT 1 FROM tracks WHERE id = ? AND missing_since IS NULL', trackId)) throw notFound('track');
    const exclude = new Set([trackId]);
    const picked = await this.pickers?.similar(userId, [trackId], n, exclude);
    if (picked) return { trackIds: picked.ids.slice(0, n), by: picked.by };
    return { trackIds: this.continueFrom(userId, [trackId], n, exclude), by: null };
  }

  /**
   * Songs that fit a description in words. The rules know nothing of how a
   * song sounds, so without a plugin that can there is no answer:
   * `available` says whether one is switched on.
   */
  async forWords(userId: string, words: string, n: number): Promise<{ available: boolean; trackIds: string[]; by: string | null }> {
    const available = !!this.pickers?.can('songsForWords');
    const picked = available ? await this.pickers!.forWords(userId, words, n) : null;
    return { available, trackIds: picked?.ids.slice(0, n) ?? [], by: picked?.by ?? null };
  }

  private artistsOf(trackIds: string[]): string[] {
    if (!trackIds.length) return [];
    return this.db
      .all<{ id: string }>(
        `SELECT artist_id AS id FROM track_artists WHERE track_id IN (${marks(trackIds.length)}) GROUP BY artist_id ORDER BY COUNT(*) DESC, MIN(position)`,
        ...trackIds,
      )
      .map((r) => r.id);
  }

  private genresOf(where: string, params: string[], limit: number): number[] {
    return this.db
      .all<{ id: number }>(
        `SELECT tg.genre_id AS id FROM track_genres tg WHERE ${where} GROUP BY tg.genre_id ORDER BY COUNT(*) DESC LIMIT ?`, ...params, limit)
      .map((r) => r.id);
  }

  /**
   * Artists in the library that go with this one: first those credited on
   * the same songs, then those whose songs carry the same genre tags, the
   * more of their catalogue the better.
   */
  related(artistId: string, limit = 12): string[] {
    const cached = this.relatedCache.get(artistId);
    if (cached && this.now() - cached.at < 3_600_000) return cached.ids.slice(0, limit);
    const together = this.db
      .all<{ id: string }>(
        `SELECT b.artist_id AS id FROM track_artists a JOIN track_artists b ON b.track_id = a.track_id AND b.artist_id != a.artist_id
         WHERE a.artist_id = ? GROUP BY b.artist_id ORDER BY COUNT(*) DESC LIMIT 6`, artistId)
      .map((r) => r.id);
    const genres = this.genresOf('tg.track_id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)', [artistId], 5);
    const alike = genres.length
      ? this.db
          .all<{ id: string }>(
            // Share of the artist's songs that carry one of the genres, counting only artists with a few songs.
            `SELECT ta.artist_id AS id,
                    COUNT(DISTINCT ta.track_id) * 1.0 / (SELECT COUNT(*) FROM track_artists x WHERE x.artist_id = ta.artist_id) AS share,
                    COUNT(DISTINCT ta.track_id) AS n
             FROM track_genres tg JOIN track_artists ta ON ta.track_id = tg.track_id
             WHERE tg.genre_id IN (${marks(genres.length)}) AND ta.artist_id != ?
             GROUP BY ta.artist_id HAVING n >= 3 ORDER BY share * MIN(n, 20) DESC LIMIT 40`,
            ...genres, artistId,
          )
          .map((r) => r.id)
      : [];
    const names = new Set(
      this.db.all<{ id: string }>("SELECT id FROM artists WHERE name_key IN ('various artists', 'unknown artist', '')").map((r) => r.id),
    );
    const ids = [...new Set([...together, ...alike])].filter((id) => !names.has(id)).slice(0, 30);
    this.relatedCache.set(artistId, { at: this.now(), ids });
    if (this.relatedCache.size > 2000) this.relatedCache.delete(this.relatedCache.keys().next().value!);
    return ids.slice(0, limit);
  }

  /** How much the listener would want this one, with some chance in it. */
  private appeal(c: Candidate): number {
    return (1 + 0.4 * Math.log(1 + c.plays) + (c.liked ? 0.6 : 0)) * (0.6 + 0.8 * this.random());
  }

  /**
   * Songs to follow the ones given: more by the same artists, songs by
   * artists that go with them, songs of the same genres; in a small or
   * untagged library, anything. Not what is in `exclude`, not what played
   * in the last hours, no artist too often, no song twice in two versions.
   */
  continueFrom(userId: string, seeds: string[], n: number, exclude: Set<string>): string[] {
    const seedArtists = this.artistsOf(seeds).slice(0, 4);
    const pools: { base: number; rows: Candidate[] }[] = [];
    if (seedArtists.length) {
      pools.push({
        base: 1,
        rows: this.candidates(userId, `t.id IN (SELECT track_id FROM track_artists WHERE artist_id IN (${marks(seedArtists.length)}))`, seedArtists, 40 * seedArtists.length),
      });
      const related = [...new Set(seedArtists.slice(0, 3).flatMap((id) => this.related(id, 8)))].filter((id) => !seedArtists.includes(id));
      for (const id of related) {
        pools.push({ base: 0.8, rows: this.candidates(userId, 't.id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)', [id], 6) });
      }
    }
    const genres = seeds.length ? this.genresOf(`tg.track_id IN (${marks(seeds.length)})`, seeds, 4) : [];
    for (const genre of genres) {
      pools.push({ base: 0.45, rows: this.candidates(userId, 't.id IN (SELECT track_id FROM track_genres WHERE genre_id = ?)', [genre], 60) });
    }
    if (pools.reduce((sum, p) => sum + p.rows.length, 0) < Math.max(20, n * 2)) pools.push({ base: 0.1, rows: this.candidates(userId, '1', [], 60) });

    const recent = new Set(
      this.db.all<{ id: string }>('SELECT DISTINCT track_id AS id FROM plays WHERE user_id = ? AND played_at > ?', userId, this.now() - RECENT_MS).map((r) => r.id),
    );
    const oddSeeds = this.db
      .all<{ title: string }>(`SELECT title FROM tracks WHERE id IN (${marks(seeds.length || 1)})`, ...(seeds.length ? seeds : ['']))
      .some((r) => ODD_TAKE.test(r.title));
    const scored = new Map<string, { c: Candidate; score: number }>();
    for (const pool of pools) {
      for (const c of pool.rows) {
        if (exclude.has(c.id) || recent.has(c.id) || scored.has(c.id)) continue;
        if (!oddSeeds && ODD_TAKE.test(c.title)) continue;
        scored.set(c.id, { c, score: pool.base * this.appeal(c) });
      }
    }
    const ranked = [...scored.values()].sort((a, b) => b.score - a.score).map((s) => s.c);
    // If leaving out what played lately leaves too little, it comes back in.
    if (ranked.length < n) {
      for (const pool of pools) for (const c of pool.rows) if (!exclude.has(c.id) && !scored.has(c.id) && recent.has(c.id)) ranked.push(c);
    }
    return this.spread(ranked, n, Math.max(2, Math.ceil(n / 5)));
  }

  /** The first `n` of a ranked list with at most `perArtist` by one artist, one version of a song, and no artist twice running where that can be helped. */
  private spread(ranked: Candidate[], n: number, perArtist: number): string[] {
    const count = new Map<string, number>();
    const titles = new Set<string>();
    const picked: Candidate[] = [];
    const used = new Set<string>();
    // A second round without the cap: in a small library, more by one artist beats silence.
    for (const cap of [perArtist, Infinity]) {
      for (const c of ranked) {
        if (picked.length >= n) break;
        const artist = c.artistId ?? '';
        const key = `${artist}|${baseTitle(c.title)}`;
        if (used.has(c.id) || titles.has(key) || (count.get(artist) ?? 0) >= cap) continue;
        used.add(c.id);
        titles.add(key);
        count.set(artist, (count.get(artist) ?? 0) + 1);
        picked.push(c);
      }
    }
    // Pull apart neighbours by the same artist: swap the second with the next song by someone else.
    for (let i = 1; i < picked.length; i++) {
      if (picked[i]!.artistId !== picked[i - 1]!.artistId) continue;
      const j = picked.findIndex((c, k) => k > i && c.artistId !== picked[i - 1]!.artistId && c.artistId !== picked[i + 1]?.artistId);
      if (j > 0) [picked[i], picked[j]] = [picked[j]!, picked[i]!];
    }
    return picked.map((c) => c.id);
  }

  /** Any songs from the library, for "Shuffle All". */
  anything(userId: string, n: number, exclude: Set<string>): string[] {
    return this.candidates(userId, '1', [], n + Math.min(exclude.size, 500)).map((c) => c.id).filter((id) => !exclude.has(id)).slice(0, n);
  }

  /**
   * Songs to add to a playlist: ones that go with what is in it, not what
   * is in it already (in any version), and not what was suggested the last
   * times, until there is nothing else left to suggest.
   */
  forPlaylist(userId: string, playlistId: string, n: number): string[] {
    if (!this.db.get('SELECT 1 FROM playlists WHERE id = ? AND user_id = ?', playlistId, userId)) throw notFound('playlist');
    const members = this.db.all<{ id: string; title: string; artistId: string | null }>(
      `SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId FROM playlist_items i JOIN tracks t ON t.id = i.track_id
       WHERE i.playlist_id = ? AND t.missing_since IS NULL ORDER BY i.position`, playlistId);
    const inIt = new Set(members.map((m) => m.id));
    const versions = new Set(members.map((m) => `${m.artistId}|${baseTitle(m.title)}`));
    // An empty playlist: go by what the listener played last.
    const seeds = members.length
      ? this.shuffled(members.map((m) => m.id)).slice(0, 200)
      : this.db.all<{ id: string }>('SELECT track_id AS id FROM plays WHERE user_id = ? GROUP BY track_id ORDER BY MAX(played_at) DESC LIMIT 30', userId).map((r) => r.id);
    const shown = JSON.parse(
      this.db.get<{ track_ids: string }>('SELECT track_ids FROM playlist_suggested WHERE playlist_id = ?', playlistId)?.track_ids ?? '[]') as string[];

    const pick = (skip: string[]): string[] => {
      const ids = this.continueFrom(userId, seeds, n * 4, new Set([...inIt, ...skip]));
      if (!ids.length) return [];
      const info = new Map(
        this.db.all<{ id: string; title: string; artistId: string | null }>(
          `SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId FROM tracks t WHERE t.id IN (${marks(ids.length)})`, ...ids).map((r) => [r.id, r]),
      );
      return ids.filter((id) => !versions.has(`${info.get(id)?.artistId}|${baseTitle(info.get(id)?.title ?? '')}`)).slice(0, n);
    };
    let picked = pick(shown);
    let remembered = shown;
    if (picked.length < n && shown.length) {
      // Everything has been suggested once: start over.
      picked = pick([]);
      remembered = [];
    }
    this.db.run(
      'INSERT INTO playlist_suggested (playlist_id, track_ids) VALUES (?, ?) ON CONFLICT (playlist_id) DO UPDATE SET track_ids = excluded.track_ids',
      playlistId, JSON.stringify([...remembered, ...picked].slice(-150)),
    );
    return picked;
  }

  // --- radio -------------------------------------------------------------------

  /** What a station is built around, and what to call it. Throws when it does not exist (or is another account's playlist). */
  seedInfo(userId: string, seed: Seed): { name: string; trackIds: string[] } {
    const one = <T>(sql: string, ...params: string[]) => this.db.get<T>(sql, ...params);
    if (seed.kind === 'track') {
      const t = one<{ title: string }>('SELECT title FROM tracks WHERE id = ? AND missing_since IS NULL', seed.id);
      if (!t) throw notFound('track');
      return { name: t.title, trackIds: [seed.id] };
    }
    if (seed.kind === 'artist') {
      const a = one<{ name: string }>('SELECT name FROM artists WHERE id = ?', seed.id);
      if (!a) throw notFound('artist');
      return { name: a.name, trackIds: [] };
    }
    const row = seed.kind === 'album'
      ? one<{ name: string }>('SELECT title AS name FROM albums WHERE id = ?', seed.id)
      : one<{ name: string }>('SELECT name FROM playlists WHERE id = ? AND user_id = ?', seed.id, userId);
    if (!row) throw notFound(seed.kind);
    const trackIds = this.db
      .all<{ id: string }>(
        seed.kind === 'album'
          ? 'SELECT id FROM tracks WHERE album_id = ? AND missing_since IS NULL AND duplicate_of IS NULL ORDER BY COALESCE(disc_no, 1), track_no, path'
          : 'SELECT i.track_id AS id FROM playlist_items i JOIN tracks t ON t.id = i.track_id WHERE i.playlist_id = ? AND t.missing_since IS NULL ORDER BY i.position',
        seed.id,
      )
      .map((r) => r.id);
    return { name: row.name, trackIds };
  }

  /** A station as it was last put together, if that was within the day and it still has songs. */
  private keptRadio(userId: string, seed: Seed): string[] | null {
    const hidden = this.hidden(userId);
    const stored = this.db.get<{ track_ids: string; made_at: number }>(
      'SELECT track_ids, made_at FROM radios WHERE user_id = ? AND seed_kind = ? AND seed_id = ?', userId, seed.kind, seed.id);
    if (!stored || this.now() - stored.made_at >= RADIO_FRESH_MS) return null;
    const ids = (JSON.parse(stored.track_ids) as string[]).filter((id) => !hidden.has(id));
    const present = new Set(
      ids.length ? this.db.all<{ id: string }>(`SELECT id FROM tracks WHERE missing_since IS NULL AND id IN (${marks(ids.length)})`, ...ids).map((r) => r.id) : [],
    );
    const kept = ids.filter((id) => present.has(id));
    return kept.length ? kept : null;
  }

  private keepRadio(userId: string, seed: Seed, trackIds: string[]) {
    this.db.run(
      `INSERT INTO radios (user_id, seed_kind, seed_id, track_ids, made_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, seed_kind, seed_id) DO UPDATE SET track_ids = excluded.track_ids, made_at = excluded.made_at`,
      userId, seed.kind, seed.id, JSON.stringify(trackIds), this.now(),
    );
    this.db.run('DELETE FROM radios WHERE made_at < ?', this.now() - RADIO_KEPT_MS);
  }

  /**
   * A station: fifty songs around a song, an artist, an album or a playlist.
   * The same for a day, then put together anew; `fresh` does that now.
   * By the rules alone. `made` says that it was put together just now.
   */
  radio(userId: string, seed: Seed, fresh = false): { name: string; trackIds: string[]; made: boolean } {
    const info = this.seedInfo(userId, seed);
    const kept = fresh ? null : this.keptRadio(userId, seed);
    if (kept) return { name: info.name, trackIds: kept, made: false };
    const trackIds = this.buildRadio(userId, seed, info.trackIds);
    if (!trackIds.length) throw notFound('song to play');
    this.keepRadio(userId, seed, trackIds);
    return { name: info.name, trackIds, made: true };
  }

  /** What a plugin would put around a station's own songs, or null. */
  private async radioPicks(userId: string, seed: Seed, setIds: string[], device: string): Promise<string[] | null> {
    if (!this.pickers?.can('nextSongs')) return null;
    // An artist's station goes by the songs of theirs the listener plays most; a set by a sample of it.
    const seeds = seed.kind === 'artist'
      ? [...this.byArtists(userId, [seed.id], 400)].sort((a, b) => b.plays - a.plays || b.liked - a.liked).slice(0, 10).map((c) => c.id)
      : this.shuffled(setIds).slice(0, 50);
    if (!seeds.length) return null;
    return (await this.pickers.next(userId, 'radio', seeds, RADIO_SIZE, new Set(setIds), device))?.ids ?? null;
  }

  /** A station, with a plugin picking what goes around its own songs when one answers; else as `radio`. */
  async radioAsked(userId: string, seed: Seed, fresh = false): Promise<{ name: string; trackIds: string[] }> {
    const info = this.seedInfo(userId, seed);
    const kept = fresh ? null : this.keptRadio(userId, seed);
    if (kept) return { name: info.name, trackIds: kept };
    const picks = await this.radioPicks(userId, seed, info.trackIds, '');
    const trackIds = this.buildRadio(userId, seed, info.trackIds, RADIO_SIZE, picks ?? undefined);
    if (!trackIds.length) throw notFound('song to play');
    this.keepRadio(userId, seed, trackIds);
    return { name: info.name, trackIds };
  }

  /**
   * A station that `radio` has just made by the rules, made again with a
   * plugin's picks and opening with the same song. Null when no plugin
   * answers: the station stays as it is.
   */
  async radioAgain(userId: string, seed: Seed, leadId: string, device: string): Promise<string[] | null> {
    let info: { trackIds: string[] };
    try {
      info = this.seedInfo(userId, seed);
    } catch {
      return null; // gone in the meantime
    }
    const picks = await this.radioPicks(userId, seed, info.trackIds, device);
    if (!picks) return null;
    const trackIds = this.buildRadio(userId, seed, info.trackIds, RADIO_SIZE, picks, leadId);
    if (!trackIds.length) return null;
    this.keepRadio(userId, seed, trackIds);
    return trackIds;
  }

  private byArtists(userId: string, artistIds: string[], limit: number): Candidate[] {
    if (!artistIds.length) return [];
    return this.candidates(userId, `t.id IN (SELECT track_id FROM track_artists WHERE artist_id IN (${marks(artistIds.length)}))`, artistIds, limit)
      .filter((c) => !ODD_TAKE.test(c.title));
  }

  /** `picked`: songs a plugin chose to go around the station's own, best first; the rules fill up after them. `leadId`: the song to open with. */
  private buildRadio(userId: string, seed: Seed, setIds: string[], size = RADIO_SIZE, picked?: string[], leadId?: string): string[] {
    const hidden = this.hidden(userId);
    const inSet = new Set(setIds);
    let lead: Candidate | null = null;
    let own: Candidate[];
    let mainArtists: string[];
    let every: number;
    let perRelated: number;
    const favouritesFirst = (list: Candidate[]) => [...list].sort((a, b) => b.plays - a.plays || b.liked - a.liked);

    if (seed.kind === 'artist') {
      mainArtists = [seed.id];
      const all = favouritesFirst(this.byArtists(userId, mainArtists, 400));
      // One of the listener's favourites opens; then favourites and the rest take turns.
      lead = all.length ? all[Math.floor(this.random() * Math.min(5, all.length))]! : null;
      const rest = all.filter((c) => c !== lead);
      const favourites = rest.slice(0, Math.ceil(size * 0.3));
      const others = this.shuffled(rest.slice(favourites.length));
      own = [];
      for (let i = 0; i < Math.max(favourites.length, others.length); i++) {
        if (favourites[i]) own.push(favourites[i]!);
        if (others[i]) own.push(others[i]!);
      }
      // The longer Daily Mix has more of the artist: one of theirs, two of others.
      every = size > RADIO_SIZE ? 3 : 4;
      perRelated = 3;
    } else if (seed.kind === 'track') {
      [lead = null] = this.candidates(userId, 't.id = ?', [seed.id], 1);
      // A hidden song can still be the seed of its own station.
      lead ??= this.db.get<Candidate>(`SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId, 0 AS plays, 0 AS liked FROM tracks t WHERE t.id = ?`, seed.id) ?? null;
      mainArtists = lead?.artistId ? [lead.artistId] : [];
      const all = favouritesFirst(this.byArtists(userId, mainArtists, 400)).filter((c) => c.id !== seed.id);
      own = [...this.shuffled(all.slice(0, 8)), ...this.shuffled(all.slice(8))];
      every = 5;
      perRelated = 3;
    } else {
      const members = this.shuffled(setIds.filter((id) => !hidden.has(id)));
      [lead = null] = members.length ? this.candidates(userId, 't.id = ?', [members[0]!], 1) : [];
      mainArtists = this.artistsOf(setIds).slice(0, 4);
      own = this.shuffled(this.byArtists(userId, mainArtists, 400).filter((c) => !inSet.has(c.id)));
      every = 5;
      perRelated = 2;
    }
    if (leadId && lead && lead.id !== leadId) {
      const wanted = this.db.get<Candidate>(`SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId, 0 AS plays, 0 AS liked FROM tracks t WHERE t.id = ?`, leadId);
      if (wanted) {
        own = [lead, ...own].filter((c) => c.id !== leadId);
        lead = wanted;
      }
    }
    if (!lead) return [];

    // The others: songs by artists that go with the main ones, a few each, taking turns.
    const relatedIds = [...new Set(mainArtists.flatMap((id) => this.related(id, 12)))].filter((id) => !mainArtists.includes(id)).slice(0, 12);
    const perArtist = relatedIds.map((id) => favouritesFirst(this.byArtists(userId, [id], 12)).slice(0, perRelated * 2));
    let others: Candidate[] = [];
    for (let round = 0; round < perRelated * 2; round++) for (const list of perArtist) if (list[round]) others.push(list[round]!);
    if (others.length < size * 1.2) {
      // Too few artists go with it: songs of the same genres, then anything.
      const genres = mainArtists.length
        ? this.genresOf(`tg.track_id IN (SELECT track_id FROM track_artists WHERE artist_id IN (${marks(mainArtists.length)}))`, mainArtists, 3)
        : this.genresOf('tg.track_id = ?', [lead.id], 3);
      for (const genre of genres) {
        others.push(...this.candidates(userId, 't.id IN (SELECT track_id FROM track_genres WHERE genre_id = ?)', [genre], size * 2).filter((c) => !ODD_TAKE.test(c.title)));
      }
      if (others.length < size * 1.2) others.push(...this.candidates(userId, '1', [], size * 2).filter((c) => !ODD_TAKE.test(c.title)));
    }
    if (picked?.length) {
      const rows = new Map<string, Candidate>();
      for (let i = 0; i < picked.length; i += 500) {
        const part = picked.slice(i, i + 500);
        for (const c of this.db.all<Candidate>(
          `SELECT t.id, t.title, ${FIRST_ARTIST} AS artistId, 0 AS plays, 0 AS liked FROM tracks t WHERE t.id IN (${marks(part.length)}) AND t.missing_since IS NULL`, ...part)) rows.set(c.id, c);
      }
      const chosen = picked.flatMap((id) => (rows.has(id) && !hidden.has(id) && !ODD_TAKE.test(rows.get(id)!.title) ? [rows.get(id)!] : []));
      others = [...chosen, ...others];
    }
    others = others.filter((c) => !inSet.has(c.id) && !mainArtists.includes(c.artistId ?? ''));
    return arrangeRadio(lead, own, others, { every, perArtist: 3, size: size });
  }
}

/**
 * Puts a station in order: the lead first, a song by the station's own
 * artists every `every` places, others in between. No artist twice
 * running, no other artist more than `perArtist` times, no song in two
 * versions. Stops short rather than break one of those.
 */
export function arrangeRadio(
  lead: { id: string; title: string; artistId: string | null },
  own: { id: string; title: string; artistId: string | null }[],
  others: { id: string; title: string; artistId: string | null }[],
  rules: { every: number; perArtist: number; size: number },
): string[] {
  const out = [lead];
  const titles = new Set([`${lead.artistId}|${baseTitle(lead.title)}`]);
  const used = new Set([lead.id]);
  const count = new Map<string, number>();
  const ownQueue = [...own];
  const otherQueue = [...others];
  const take = (queue: typeof own, capped: boolean) => {
    const last = out[out.length - 1]!;
    const i = queue.findIndex((c) => {
      const artist = c.artistId ?? '';
      if (used.has(c.id) || titles.has(`${artist}|${baseTitle(c.title)}`)) return false;
      if (artist && artist === last.artistId) return false;
      return !capped || (count.get(artist) ?? 0) < rules.perArtist;
    });
    if (i < 0) return false;
    const [c] = queue.splice(i, 1);
    used.add(c!.id);
    titles.add(`${c!.artistId ?? ''}|${baseTitle(c!.title)}`);
    if (capped) count.set(c!.artistId ?? '', (count.get(c!.artistId ?? '') ?? 0) + 1);
    out.push(c!);
    return true;
  };
  while (out.length < rules.size) {
    const ownTurn = out.length % rules.every === 0;
    if (!(ownTurn ? take(ownQueue, false) || take(otherQueue, true) : take(otherQueue, true) || take(ownQueue, false))) break;
  }
  return out.map((c) => c.id);
}
