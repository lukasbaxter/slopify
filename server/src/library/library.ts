// Reading the library. Every query here returns rows already shaped like
// the contract, so the routes have nothing to do but pass them on.
import { gainSql } from '../playback/loudness.ts';
import type { AlbumSummary, ArtistSummary, Track } from '@slopify/contract';
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { searchQuery } from '../core/match.ts';

const ARTIST = `json_object('id', a.id, 'name', a.name)`;

// One track as a JSON document, built inside SQLite. A value that comes out
// of a subquery is plain text to SQLite; json() marks it as JSON again, so
// it nests instead of arriving as a quoted string.
const TRACK = `
  json_object(
    'id', t.id,
    'title', t.title,
    'artists', json((SELECT json_group_array(json(x.doc)) FROM (
                  SELECT ${ARTIST} AS doc FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
                  WHERE ta.track_id = t.id ORDER BY ta.position) x)),
    'album', json_object('id', al.id, 'title', al.title),
    'albumArtist', json((SELECT ${ARTIST} FROM artists a WHERE a.id = al.artist_id)),
    'trackNo', t.track_no,
    'discNo', t.disc_no,
    'year', t.year,
    'durationMs', t.duration_ms,
    'genres', json((SELECT json_group_array(g.name) FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
                    WHERE tg.track_id = t.id)),
    'art', COALESCE(t.art, al.art),
    'format', json_object('codec', t.codec, 'bitrate', t.bitrate, 'sampleRate', t.sample_rate,
                          'bitDepth', t.bit_depth, 'channels', t.channels),
    'addedAt', t.added_at,
    'gain', json_object(
      'track', ${gainSql('t.loudness', 't.true_peak')},
      'album', COALESCE(${gainSql('al.loudness', 'al.true_peak')}, ${gainSql('t.loudness', 't.true_peak')}))
  )`;
const TRACKS_FROM = `FROM tracks t JOIN albums al ON al.id = t.album_id`;
const PRESENT = `t.missing_since IS NULL`;
// What lists show: of a song an album holds more than once, one copy (see duplicates.ts).
const LISTED = `${PRESENT} AND t.duplicate_of IS NULL`;

const ALBUM = `
  json_object(
    'id', al.id,
    'title', al.title,
    'artist', json((SELECT ${ARTIST} FROM artists a WHERE a.id = al.artist_id)),
    'year', al.year,
    'art', al.art,
    'trackCount', al.track_count,
    'durationMs', al.duration_ms,
    'addedAt', al.added_at
  )`;

const ARTIST_SUMMARY = `
  json_object('id', a.id, 'name', a.name, 'art', a.art,
              'albumCount', a.album_count, 'trackCount', a.track_count)`;
// Artists with nothing left in the library are not listed.
const ARTIST_LISTED = `(a.track_count > 0 OR a.album_count > 0)`;

const ALBUM_ORDER = {
  title: 'al.sort_title, al.id',
  artist: '(SELECT a.sort_name FROM artists a WHERE a.id = al.artist_id), al.year, al.sort_title',
  year: 'al.year DESC NULLS LAST, al.sort_title',
  added: 'al.added_at DESC, al.sort_title',
};

export class Library {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  private docs<T>(sql: string, ...params: (string | number)[]): T[] {
    return this.db.all<{ doc: string }>(sql, ...params).map((r) => JSON.parse(r.doc) as T);
  }

  private count(sql: string, ...params: (string | number)[]): number {
    return this.db.get<{ n: number }>(sql, ...params)!.n;
  }

  summary() {
    const totals = this.db.get<{ tracks: number; durationMs: number }>(
      `SELECT COUNT(*) AS tracks, COALESCE(SUM(duration_ms), 0) AS durationMs FROM tracks t WHERE ${LISTED}`,
    )!;
    return {
      version: this.db.get<{ value: string }>("SELECT value FROM server_state WHERE key = 'library_version'")?.value ?? '0',
      artists: this.count(`SELECT COUNT(*) AS n FROM artists a WHERE ${ARTIST_LISTED}`),
      albums: this.count('SELECT COUNT(*) AS n FROM albums WHERE track_count > 0'),
      ...totals,
    };
  }

  artists(offset: number, limit: number) {
    return {
      items: this.docs<ArtistSummary>(
        `SELECT ${ARTIST_SUMMARY} AS doc FROM artists a WHERE ${ARTIST_LISTED}
         ORDER BY a.sort_name, a.id LIMIT ? OFFSET ?`,
        limit, offset,
      ),
      total: this.count(`SELECT COUNT(*) AS n FROM artists a WHERE ${ARTIST_LISTED}`),
    };
  }

  artist(id: string) {
    const [artist] = this.docs<ArtistSummary>(`SELECT ${ARTIST_SUMMARY} AS doc FROM artists a WHERE a.id = ?`, id);
    if (!artist) throw notFound('artist');
    return {
      ...artist,
      backdrop: this.db.get<{ backdrop: string | null }>('SELECT backdrop FROM artists WHERE id = ?', id)!.backdrop,
      albums: this.docs<AlbumSummary>(
        `SELECT ${ALBUM} AS doc FROM albums al WHERE al.artist_id = ? AND al.track_count > 0
         ORDER BY al.year DESC NULLS LAST, al.sort_title`,
        id,
      ),
      appearsOn: this.docs<AlbumSummary>(
        `SELECT ${ALBUM} AS doc FROM albums al
         WHERE al.artist_id != ? AND al.track_count > 0 AND al.id IN (
           SELECT t.album_id FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
           WHERE ta.artist_id = ? AND ${LISTED})
         ORDER BY al.year DESC NULLS LAST, al.sort_title`,
        id, id,
      ),
    };
  }

  artistTracks(id: string, offset: number, limit: number) {
    if (!this.db.get('SELECT 1 FROM artists WHERE id = ?', id)) throw notFound('artist');
    // Credited songs, and the songs of the artist's own albums: a composer owns the album
    // of their works while the songs are credited to the performers.
    const where = `(t.id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)
      OR t.album_id IN (SELECT id FROM albums WHERE artist_id = ?)) AND ${LISTED}`;
    return {
      items: this.docs<Track>(
        `SELECT ${TRACK} AS doc ${TRACKS_FROM} WHERE ${where}
         ORDER BY al.year DESC NULLS LAST, al.sort_title, t.disc_no, t.track_no, t.path LIMIT ? OFFSET ?`,
        id, id, limit, offset,
      ),
      total: this.count(`SELECT COUNT(*) AS n FROM tracks t WHERE ${where}`, id, id),
    };
  }

  albums(offset: number, limit: number, sort: keyof typeof ALBUM_ORDER) {
    return {
      items: this.docs<AlbumSummary>(
        `SELECT ${ALBUM} AS doc FROM albums al WHERE al.track_count > 0 ORDER BY ${ALBUM_ORDER[sort]} LIMIT ? OFFSET ?`,
        limit, offset,
      ),
      total: this.count('SELECT COUNT(*) AS n FROM albums WHERE track_count > 0'),
    };
  }

  /** The albums of one broad genre (see genres.ts), newest first. */
  albumsOfGenre(genre: string, offset: number, limit: number) {
    return {
      items: this.docs<AlbumSummary>(
        `SELECT ${ALBUM} AS doc FROM albums al WHERE al.genre = ? AND al.track_count > 0
         ORDER BY al.year DESC NULLS LAST, al.sort_title LIMIT ? OFFSET ?`,
        genre, limit, offset,
      ),
      total: this.count('SELECT COUNT(*) AS n FROM albums WHERE genre = ? AND track_count > 0', genre),
    };
  }

  album(id: string) {
    const [album] = this.docs<AlbumSummary>(`SELECT ${ALBUM} AS doc FROM albums al WHERE al.id = ?`, id);
    if (!album) throw notFound('album');
    return {
      ...album,
      genres: this.db
        .all<{ name: string }>(
          `SELECT g.name FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
           JOIN tracks t ON t.id = tg.track_id WHERE t.album_id = ? AND ${LISTED}
           GROUP BY g.id ORDER BY COUNT(*) DESC, g.name`,
          id,
        )
        .map((g) => g.name),
      tracks: this.docs<Track>(
        `SELECT ${TRACK} AS doc ${TRACKS_FROM} WHERE t.album_id = ? AND ${LISTED}
         ORDER BY COALESCE(t.disc_no, 1), t.track_no, t.path`,
        id,
      ),
    };
  }

  track(id: string): Track {
    const [track] = this.tracks([id]);
    if (!track) throw notFound('track');
    return track;
  }

  /** In the order asked; ids that are unknown or whose file is gone are left out. */
  tracks(ids: string[]): Track[] {
    if (!ids.length) return [];
    const found = new Map(
      this.docs<Track>(
        `SELECT ${TRACK} AS doc ${TRACKS_FROM} WHERE t.id IN (${ids.map(() => '?').join(',')}) AND ${PRESENT}`,
        ...ids,
      ).map((t) => [t.id, t]),
    );
    return ids.map((id) => found.get(id)).filter((t) => t !== undefined);
  }

  /** Albums by id, in the order asked. */
  albumsByIds(ids: string[]): AlbumSummary[] {
    if (!ids.length) return [];
    const rows = this.docs<AlbumSummary>(
      `SELECT ${ALBUM} AS doc FROM albums al WHERE al.id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r) => r !== undefined);
  }

  /** Artists by id, in the order asked. */
  artistsByIds(ids: string[]): ArtistSummary[] {
    if (!ids.length) return [];
    const rows = this.docs<ArtistSummary>(
      `SELECT ${ARTIST_SUMMARY} AS doc FROM artists a WHERE a.id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r) => r !== undefined);
  }

  search(q: string, limit: number) {
    const query = searchQuery(q);
    if (!query) return { tracks: [], albums: [], artists: [] };
    // Best matches first, as FTS ranks them.
    const refs = (kind: string) =>
      this.db
        .all<{ ref: string }>(
          'SELECT ref FROM search WHERE search MATCH ? AND kind = ? ORDER BY rank LIMIT ?',
          query, kind, limit,
        )
        .map((r) => r.ref);
    return {
      tracks: this.tracks(refs('track')),
      albums: this.albumsByIds(refs('album')),
      artists: this.artistsByIds(refs('artist')),
    };
  }

  scanStatus(running: boolean, filesSeen: number) {
    const last = this.db.get<{
      startedAt: number; finishedAt: number | null; files: number; added: number;
      changed: number; moved: number; removed: number; note: string | null;
    }>(
      `SELECT started_at AS startedAt, finished_at AS finishedAt, files, added, changed, moved, removed, note
       FROM scans ORDER BY id DESC LIMIT 1`,
    );
    return { running, filesSeen: running ? filesSeen : 0, last: last ?? null };
  }
}
