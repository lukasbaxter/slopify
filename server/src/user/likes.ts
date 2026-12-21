// Liked songs, saved albums and followed artists.
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import type { Library } from '../library/library.ts';

const KINDS = {
  track: { table: 'track_likes', column: 'track_id', time: 'liked_at', of: 'tracks', name: 'track' },
  album: { table: 'album_saves', column: 'album_id', time: 'saved_at', of: 'albums', name: 'album' },
  artist: { table: 'artist_follows', column: 'artist_id', time: 'followed_at', of: 'artists', name: 'artist' },
} as const;
type Kind = keyof typeof KINDS;

export class Likes {
  private readonly db: Db;
  private readonly library: Library;
  private readonly now: () => number;

  constructor(db: Db, library: Library, now: () => number) {
    this.db = db;
    this.library = library;
    this.now = now;
  }

  /** Liking twice keeps the first time. */
  add(kind: Kind, userId: string, id: string, at?: number) {
    const k = KINDS[kind];
    if (!this.db.get(`SELECT 1 FROM ${k.of} WHERE id = ?`, id)) throw notFound(k.name);
    this.db.run(
      `INSERT INTO ${k.table} (user_id, ${k.column}, ${k.time}) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      userId, id, at ?? this.now(),
    );
  }

  remove(kind: Kind, userId: string, id: string) {
    const k = KINDS[kind];
    this.db.run(`DELETE FROM ${k.table} WHERE user_id = ? AND ${k.column} = ?`, userId, id);
    // Its place in Your Library goes too, so saving it again puts it on top like anything new.
    if (kind !== 'track') this.db.run('DELETE FROM library_places WHERE user_id = ? AND kind = ? AND item_id = ?', userId, kind, id);
  }

  private rows(kind: Kind, userId: string, limit = -1, offset = 0) {
    const k = KINDS[kind];
    return this.db.all<{ id: string; at: number }>(
      `SELECT ${k.column} AS id, ${k.time} AS at FROM ${k.table} WHERE user_id = ?
       ORDER BY ${k.time} DESC, ${k.column} LIMIT ? OFFSET ?`,
      userId, limit, offset,
    );
  }

  trackIds(userId: string): Record<string, number> {
    return Object.fromEntries(this.rows('track', userId).map((r) => [r.id, r.at]));
  }

  tracks(userId: string, offset: number, limit: number) {
    // Songs whose file is gone stay liked but are not listed.
    const present = `SELECT COUNT(*) AS n FROM track_likes l JOIN tracks t ON t.id = l.track_id
                     WHERE l.user_id = ? AND t.missing_since IS NULL`;
    const rows = this.db.all<{ id: string; at: number }>(
      `SELECT l.track_id AS id, l.liked_at AS at FROM track_likes l JOIN tracks t ON t.id = l.track_id
       WHERE l.user_id = ? AND t.missing_since IS NULL ORDER BY l.liked_at DESC, l.track_id LIMIT ? OFFSET ?`,
      userId, limit, offset,
    );
    const tracks = new Map(this.library.tracks(rows.map((r) => r.id)).map((t) => [t.id, t]));
    return {
      items: rows.flatMap((r) => (tracks.has(r.id) ? [{ likedAt: r.at, track: tracks.get(r.id)! }] : [])),
      total: this.db.get<{ n: number }>(present, userId)!.n,
    };
  }

  albums(userId: string) {
    const rows = this.rows('album', userId);
    const albums = new Map(this.library.albumsByIds(rows.map((r) => r.id)).map((a) => [a.id, a]));
    return rows.flatMap((r) => (albums.has(r.id) ? [{ savedAt: r.at, album: albums.get(r.id)! }] : []));
  }

  artists(userId: string) {
    const rows = this.rows('artist', userId);
    const artists = new Map(this.library.artistsByIds(rows.map((r) => r.id)).map((a) => [a.id, a]));
    return rows.flatMap((r) => (artists.has(r.id) ? [{ followedAt: r.at, artist: artists.get(r.id)! }] : []));
  }
}
