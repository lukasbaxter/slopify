// The play log and what is worked out from it: Home, top songs, history and
// listening statistics.
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import type { Library } from '../library/library.ts';
import type { Playlists } from './playlists.ts';

const DAY = 86_400_000;
const SAME_PLAY_MS = 60_000;
/** Different songs a year needs before it gets a top songs list. */
const TOP_SONGS_MIN = 10;

export type Range = 'today' | 'week' | '4w' | '6m' | 'year' | 'all';
type Source = { kind: 'album' | 'playlist' | 'artist'; id: string };

export interface PlayInput {
  trackId: string;
  id?: string | undefined;
  listenedMs?: number | undefined;
  at?: number | undefined;
  client?: string | undefined;
  from?: Source | undefined;
  picked: boolean;
}

/**
 * Where a range starts, and where the one before it starts.
 * `tz` is minutes behind UTC; days, weeks and years are the listener's own.
 */
export function rangeStart(range: Range, now: number, tz: number): { from: number; previousFrom: number } | null {
  const shift = tz * 60_000;
  const local = new Date(now - shift);
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + shift;
  switch (range) {
    case 'all':
      return null;
    case 'today':
      return { from: today, previousFrom: today - DAY };
    case 'week': {
      const from = today - ((local.getUTCDay() + 6) % 7) * DAY; // Monday
      return { from, previousFrom: from - 7 * DAY };
    }
    case 'year':
      return {
        from: Date.UTC(local.getUTCFullYear(), 0, 1) + shift,
        previousFrom: Date.UTC(local.getUTCFullYear() - 1, 0, 1) + shift,
      };
    case '4w':
      return { from: now - 28 * DAY, previousFrom: now - 56 * DAY };
    case '6m':
      return { from: now - 183 * DAY, previousFrom: now - 366 * DAY };
  }
}

export class Plays {
  private readonly db: Db;
  private readonly library: Library;
  private readonly playlists: Playlists;
  private readonly now: () => number;
  /**
   * Told about each new play that is not an import: scrobbling listens here.
   * Also for plays made offline and sent up to twelve days later (Last.fm takes nothing older than two weeks).
   */
  readonly listeners: ((userId: string, trackId: string, at: number) => void)[] = [];

  constructor(db: Db, library: Library, playlists: Playlists, now: () => number) {
    this.db = db;
    this.library = library;
    this.playlists = playlists;
    this.now = now;
  }

  record(userId: string, play: PlayInput): boolean {
    const track = this.db.get<{ album_id: string }>('SELECT album_id FROM tracks WHERE id = ?', play.trackId);
    if (!track) throw notFound('track');
    const now = this.now();
    // A device with a wrong clock cannot put plays in the future.
    const at = Math.min(play.at ?? now, now);
    if (play.id && this.db.get('SELECT 1 FROM plays WHERE user_id = ? AND event_id = ?', userId, play.id)) return false;
    const known = this.db.get(
      'SELECT 1 FROM plays WHERE user_id = ? AND track_id = ? AND played_at BETWEEN ? AND ?',
      userId, play.trackId, at - SAME_PLAY_MS, at + SAME_PLAY_MS,
    );
    if (known) return false;
    const source = this.sourceOf(userId, play, track.album_id);
    this.db.run(
      `INSERT INTO plays (user_id, track_id, played_at, client, source_kind, source_id, event_id, listened_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, play.trackId, at, play.client ?? null, source?.kind ?? null, source?.id ?? null,
      play.id ?? null, play.listenedMs ?? null,
    );
    if (now - at < 12 * 86_400_000 && play.client !== 'import') for (const tell of this.listeners) tell(userId, play.trackId, at);
    return true;
  }

  /**
   * What a play was picked from, for Home's shortcuts: the album, playlist
   * or artist the listener chose, and only while the song really is part of
   * it. What plays by itself afterwards (past the end of an album, a mix,
   * radio) has no source and never shows up there.
   */
  private sourceOf(userId: string, play: PlayInput, albumId: string): Source | null {
    const from = play.from;
    if (!from) return play.picked ? { kind: 'album', id: albumId } : null;
    if (from.kind === 'album') return from.id === albumId ? from : null;
    if (from.kind === 'artist') {
      const credited = this.db.get(
        `SELECT 1 FROM track_artists WHERE track_id = ? AND artist_id = ?
         UNION ALL SELECT 1 FROM albums WHERE id = ? AND artist_id = ?`,
        play.trackId, from.id, albumId, from.id,
      );
      return credited ? from : null;
    }
    const inPlaylist = this.db.get(
      `SELECT 1 FROM playlists p JOIN playlist_items i ON i.playlist_id = p.id
       WHERE p.id = ? AND p.user_id = ? AND i.track_id = ? LIMIT 1`,
      from.id, userId, play.trackId,
    );
    return inPlaylist ? from : null;
  }

  home(userId: string) {
    const picked = this.db.all<{ kind: Source['kind']; id: string }>(
      `SELECT source_kind AS kind, source_id AS id FROM plays
       WHERE user_id = ? AND source_kind IS NOT NULL
       GROUP BY source_kind, source_id ORDER BY MAX(played_at) DESC LIMIT 24`,
      userId,
    );
    const albums = new Map(this.library.albumsByIds(picked.filter((p) => p.kind === 'album').map((p) => p.id)).map((a) => [a.id, a]));
    const artists = new Map(this.library.artistsByIds(picked.filter((p) => p.kind === 'artist').map((p) => p.id)).map((a) => [a.id, a]));
    const playlists = new Map(this.playlists.list(userId).map((p) => [p.id, p]));
    const recents: (
      | { kind: 'album'; album: NonNullable<ReturnType<typeof albums.get>> }
      | { kind: 'artist'; artist: NonNullable<ReturnType<typeof artists.get>> }
      | { kind: 'playlist'; playlist: NonNullable<ReturnType<typeof playlists.get>> }
    )[] = [];
    for (const p of picked) {
      if (p.kind === 'album' && albums.has(p.id)) recents.push({ kind: 'album', album: albums.get(p.id)! });
      else if (p.kind === 'artist' && artists.has(p.id)) recents.push({ kind: 'artist', artist: artists.get(p.id)! });
      else if (p.kind === 'playlist' && playlists.has(p.id)) recents.push({ kind: 'playlist', playlist: playlists.get(p.id)! });
    }
    // Room left: the albums of the latest plays (history from an import has
    // no record of what was picked).
    if (recents.length < 24) {
      const shown = new Set(recents.flatMap((r) => (r.kind === 'album' ? [r.album.id] : [])));
      const more = this.lastAlbums(userId, 24).filter((id) => !shown.has(id));
      for (const album of this.library.albumsByIds(more)) {
        if (recents.length >= 24) break;
        recents.push({ kind: 'album', album });
      }
    }

    const top = this.db.all<{ id: string; n: number }>(
      `SELECT track_id AS id, COUNT(*) AS n FROM plays WHERE user_id = ? AND played_at > ?
       GROUP BY track_id ORDER BY n DESC, MAX(played_at) DESC LIMIT 50`,
      userId, this.now() - 28 * DAY,
    );
    return {
      recents,
      topTracks: this.withTracks(top, (r, track) => ({ plays: r.n, track })),
      newestAlbums: this.library.albums(0, 24, 'added').items,
    };
  }

  /**
   * The albums of the newest plays, newest first. Reads down the play log
   * (it is in time order) until there are enough, instead of grouping all
   * of it: on an account with 137,000 plays the grouped query took 160 ms.
   */
  private lastAlbums(userId: string, count: number): string[] {
    const ids = new Set<string>();
    let before = Number.MAX_SAFE_INTEGER;
    while (ids.size < count) {
      const rows = this.db.all<{ at: number; album: string }>(
        `SELECT p.played_at AS at, t.album_id AS album FROM plays p JOIN tracks t ON t.id = p.track_id
         WHERE p.user_id = ? AND p.played_at < ? ORDER BY p.played_at DESC LIMIT 200`,
        userId, before,
      );
      for (const r of rows) if (ids.size < count) ids.add(r.album);
      if (rows.length < 200) break;
      before = rows[rows.length - 1]!.at;
    }
    return [...ids];
  }

  /** Joins rows to their songs, leaving out songs whose file is gone. */
  private withTracks<R extends { id: string }, O>(rows: R[], make: (row: R, track: ReturnType<Library['track']>) => O): O[] {
    const tracks = new Map(this.library.tracks([...new Set(rows.map((r) => r.id))]).map((t) => [t.id, t]));
    return rows.flatMap((r) => (tracks.has(r.id) ? [make(r, tracks.get(r.id)!)] : []));
  }

  topSongsYears(userId: string, tz: number) {
    const rows = this.db.all<{ year: number; id: string; songs: number; plays: number }>(
      `WITH per AS (
         SELECT CAST(strftime('%Y', (played_at - ?) / 1000, 'unixepoch') AS INTEGER) AS year, track_id, COUNT(*) AS n, MAX(played_at) AS last
         FROM plays WHERE user_id = ? GROUP BY year, track_id),
       ranked AS (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY year ORDER BY n DESC, last DESC) AS place,
                COUNT(*) OVER (PARTITION BY year) AS songs, SUM(n) OVER (PARTITION BY year) AS plays FROM per)
       SELECT year, track_id AS id, songs, plays FROM ranked WHERE place = 1 AND songs >= ? ORDER BY year DESC`,
      tz * 60_000, userId, TOP_SONGS_MIN,
    );
    const tracks = new Map(this.library.tracks(rows.map((r) => r.id)).map((t) => [t.id, t]));
    return rows.map((r) => ({ year: r.year, songs: r.songs, plays: r.plays, top: tracks.get(r.id) ?? null }));
  }

  topSongs(userId: string, year: number, tz: number) {
    const shift = tz * 60_000;
    const rows = this.db.all<{ id: string; n: number }>(
      `SELECT track_id AS id, COUNT(*) AS n FROM plays WHERE user_id = ? AND played_at >= ? AND played_at < ?
       GROUP BY track_id ORDER BY n DESC, MAX(played_at) DESC LIMIT 100`,
      userId, Date.UTC(year, 0, 1) + shift, Date.UTC(year + 1, 0, 1) + shift,
    );
    return this.withTracks(rows, (r, track) => ({ plays: r.n, track }));
  }

  history(userId: string, before: number | undefined, limit: number) {
    const rows = this.db.all<{ id: string; at: number; client: string | null }>(
      'SELECT track_id AS id, played_at AS at, client FROM plays WHERE user_id = ? AND played_at < ? ORDER BY played_at DESC LIMIT ?',
      userId, before ?? Number.MAX_SAFE_INTEGER, limit,
    );
    return this.withTracks(rows, (r, track) => ({ at: r.at, client: r.client, track }));
  }

  stats(userId: string, range: Range, tz: number) {
    const now = this.now();
    const start = rangeStart(range, now, tz);
    const from = start?.from ?? 0;
    const shift = tz * 60_000;
    const day = `strftime('%Y-%m-%d', (p.played_at - ${shift}) / 1000, 'unixepoch')`;
    const WHERE = 'p.user_id = ? AND p.played_at >= ? AND p.played_at < ?';
    const JOINED = 'FROM plays p JOIN tracks t ON t.id = p.track_id';

    const totals = (a: number, b: number) => {
      const row = this.db.get<{ streams: number; ms: number; days: number; tracks: number; albums: number }>(
        `SELECT COUNT(*) AS streams, COALESCE(SUM(t.duration_ms), 0) AS ms, COUNT(DISTINCT ${day}) AS days,
                COUNT(DISTINCT p.track_id) AS tracks, COUNT(DISTINCT t.album_id) AS albums ${JOINED} WHERE ${WHERE}`,
        userId, a, b,
      )!;
      const artists = this.db.get<{ n: number }>(
        `SELECT COUNT(DISTINCT ta.artist_id) AS n FROM plays p JOIN track_artists ta ON ta.track_id = p.track_id WHERE ${WHERE}`,
        userId, a, b,
      )!.n;
      return {
        streams: row.streams,
        minutes: Math.round(row.ms / 60_000),
        daysStreamed: row.days,
        uniqueTracks: row.tracks,
        uniqueArtists: artists,
        uniqueAlbums: row.albums,
      };
    };

    const end = now + 1;
    const args = [userId, from, end] as const;
    type Top = { id: string; count: number; seconds: number };
    const ORDER = 'ORDER BY count DESC, seconds DESC LIMIT 50';
    const SUMS = 'COUNT(*) AS count, CAST(ROUND(SUM(t.duration_ms) / 1000.0) AS INTEGER) AS seconds';
    const topTracks = this.db.all<Top>(`SELECT p.track_id AS id, ${SUMS} ${JOINED} WHERE ${WHERE} GROUP BY p.track_id ${ORDER}`, ...args);
    const topAlbums = this.db.all<Top>(`SELECT t.album_id AS id, ${SUMS} ${JOINED} WHERE ${WHERE} GROUP BY t.album_id ${ORDER}`, ...args);
    const topArtists = this.db.all<Top>(
      `SELECT ta.artist_id AS id, ${SUMS} ${JOINED} JOIN track_artists ta ON ta.track_id = p.track_id WHERE ${WHERE} GROUP BY ta.artist_id ${ORDER}`,
      ...args,
    );
    const topGenres = this.db.all<{ name: string; count: number }>(
      `SELECT g.name, COUNT(*) AS count FROM plays p JOIN track_genres tg ON tg.track_id = p.track_id JOIN genres g ON g.id = tg.genre_id
       WHERE ${WHERE} GROUP BY g.id ORDER BY count DESC, g.name LIMIT 12`,
      ...args,
    );
    const perDay = this.db.all<{ day: string; count: number; minutes: number }>(
      `SELECT ${day} AS day, COUNT(*) AS count, CAST(ROUND(SUM(t.duration_ms) / 60000.0) AS INTEGER) AS minutes
       ${JOINED} WHERE ${WHERE} GROUP BY day ORDER BY day`,
      ...args,
    );
    const byHour = new Array<number>(24).fill(0);
    const byHourSeconds = new Array<number>(24).fill(0);
    for (const r of this.db.all<{ hour: number; count: number; seconds: number }>(
      `SELECT CAST(strftime('%H', (p.played_at - ${shift}) / 1000, 'unixepoch') AS INTEGER) AS hour, ${SUMS}
       ${JOINED} WHERE ${WHERE} GROUP BY hour`,
      ...args,
    )) {
      byHour[r.hour] = r.count;
      byHourSeconds[r.hour] = r.seconds;
    }

    const albums = new Map(this.library.albumsByIds(topAlbums.map((r) => r.id)).map((a) => [a.id, a]));
    const artists = new Map(this.library.artistsByIds(topArtists.map((r) => r.id)).map((a) => [a.id, a]));
    return {
      ...totals(from, end),
      total: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM plays WHERE user_id = ?', userId)!.n,
      previous: start ? totals(start.previousFrom, start.from) : null,
      topTracks: this.withTracks(topTracks, (r, track) => ({ count: r.count, seconds: r.seconds, track })),
      topArtists: topArtists.flatMap((r) => (artists.has(r.id) ? [{ count: r.count, seconds: r.seconds, artist: artists.get(r.id)! }] : [])),
      topAlbums: topAlbums.flatMap((r) => (albums.has(r.id) ? [{ count: r.count, seconds: r.seconds, album: albums.get(r.id)! }] : [])),
      topGenres,
      perDay,
      byHour,
      byHourSeconds,
    };
  }
}
