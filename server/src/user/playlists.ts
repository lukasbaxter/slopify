// Playlists. Each belongs to one account; nobody else can see or change it.
import type { Db } from '../core/db.ts';
import { badRequest, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import type { Artwork } from '../library/artwork.ts';
import type { Library } from '../library/library.ts';

const MAX_ITEMS = 10_000;

interface SummaryRow {
  id: string;
  name: string;
  art: string | null;
  trackCount: number;
  durationMs: number;
  createdAt: number;
  updatedAt: number;
}

// Counts and the cover leave out songs whose file is gone.
const SUMMARY = `
  SELECT p.id, p.name, p.created_at AS createdAt, p.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM playlist_items i JOIN tracks t ON t.id = i.track_id
     WHERE i.playlist_id = p.id AND t.missing_since IS NULL) AS trackCount,
    (SELECT COALESCE(SUM(t.duration_ms), 0) FROM playlist_items i JOIN tracks t ON t.id = i.track_id
     WHERE i.playlist_id = p.id AND t.missing_since IS NULL) AS durationMs,
    COALESCE(p.art, (
      SELECT COALESCE(t.art, al.art) FROM playlist_items i JOIN tracks t ON t.id = i.track_id
      JOIN albums al ON al.id = t.album_id
      WHERE i.playlist_id = p.id AND t.missing_since IS NULL AND COALESCE(t.art, al.art) IS NOT NULL
      ORDER BY i.position LIMIT 1)) AS art
  FROM playlists p`;

export class Playlists {
  private readonly db: Db;
  private readonly library: Library;
  private readonly artwork: Artwork;
  private readonly now: () => number;

  constructor(db: Db, library: Library, artwork: Artwork, now: () => number) {
    this.db = db;
    this.library = library;
    this.artwork = artwork;
    this.now = now;
  }

  list(userId: string): SummaryRow[] {
    return this.db.all<SummaryRow>(`${SUMMARY} WHERE p.user_id = ? ORDER BY p.updated_at DESC, p.id`, userId);
  }

  /** The playlist if it is this user's; otherwise it does not exist as far as they can tell. */
  summary(userId: string, id: string): SummaryRow {
    const row = this.db.get<SummaryRow>(`${SUMMARY} WHERE p.id = ? AND p.user_id = ?`, id, userId);
    if (!row) throw notFound('playlist');
    return row;
  }

  get(userId: string, id: string) {
    const summary = this.summary(userId, id);
    const rows = this.db.all<{ id: string; track_id: string; added_at: number }>(
      'SELECT id, track_id, added_at FROM playlist_items WHERE playlist_id = ? ORDER BY position', id);
    const tracks = new Map(this.library.tracks([...new Set(rows.map((r) => r.track_id))]).map((t) => [t.id, t]));
    return {
      ...summary,
      items: rows.flatMap((r) =>
        tracks.has(r.track_id) ? [{ id: r.id, addedAt: r.added_at, track: tracks.get(r.track_id)! }] : []),
    };
  }

  create(userId: string, name: string, trackIds: string[]): SummaryRow {
    const id = newId();
    const now = this.now();
    this.db.transaction(() => {
      this.db.run('INSERT INTO playlists (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, userId, name, now, now);
      this.append(id, trackIds, now);
    });
    return this.summary(userId, id);
  }

  rename(userId: string, id: string, name: string): SummaryRow {
    this.summary(userId, id);
    this.db.run('UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?', name, this.now(), id);
    return this.summary(userId, id);
  }

  delete(userId: string, id: string) {
    this.summary(userId, id);
    this.db.run('DELETE FROM playlists WHERE id = ?', id);
    this.db.run("DELETE FROM library_places WHERE user_id = ? AND kind = 'playlist' AND item_id = ?", userId, id);
  }

  setCover(userId: string, id: string, image: Uint8Array): SummaryRow {
    this.summary(userId, id);
    const art = this.artwork.store(image, this.now());
    if (!art) throw badRequest('That is not a picture (JPEG, PNG, WebP or GIF)');
    this.db.run('UPDATE playlists SET art = ?, updated_at = ? WHERE id = ?', art, this.now(), id);
    return this.summary(userId, id);
  }

  add(userId: string, id: string, trackIds: string[]): number {
    this.summary(userId, id);
    return this.db.transaction(() => {
      const added = this.append(id, trackIds, this.now());
      this.db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', this.now(), id);
      return added;
    });
  }

  /** Appends the ids the library knows. Call inside a transaction. */
  private append(id: string, trackIds: string[], now: number): number {
    // Only songs the library has go in: a client cannot fill the database with strings nothing reads.
    const known = trackIds.filter((t) => this.db.get('SELECT 1 FROM tracks WHERE id = ?', t));
    const stats = this.db.get<{ n: number; last: number }>(
      'SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS last FROM playlist_items WHERE playlist_id = ?', id)!;
    if (stats.n + known.length > MAX_ITEMS) throw badRequest(`A playlist holds at most ${MAX_ITEMS} songs`);
    known.forEach((trackId, i) =>
      this.db.run(
        'INSERT INTO playlist_items (id, playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?, ?)',
        newId(), id, trackId, stats.last + 1 + i, now,
      ));
    return known.length;
  }

  /** Which of these the playlist already has: each id once, in the order given. */
  contains(userId: string, id: string, trackIds: string[]): string[] {
    this.summary(userId, id);
    const have = new Set(
      this.db.all<{ track_id: string }>('SELECT track_id FROM playlist_items WHERE playlist_id = ?', id).map((r) => r.track_id));
    return [...new Set(trackIds)].filter((t) => have.has(t));
  }

  remove(userId: string, id: string, itemId: string) {
    this.summary(userId, id);
    this.db.transaction(() => {
      if (this.db.run('DELETE FROM playlist_items WHERE id = ? AND playlist_id = ?', itemId, id) === 0) throw notFound('playlist item');
      this.renumber(id, this.order(id));
    });
  }

  /** Puts one item at index `to` (0 is the top; past the end means last). */
  move(userId: string, id: string, itemId: string, to: number) {
    this.summary(userId, id);
    this.db.transaction(() => {
      const order = this.order(id);
      const from = order.indexOf(itemId);
      if (from < 0) throw notFound('playlist item');
      order.splice(from, 1);
      order.splice(Math.min(to, order.length), 0, itemId);
      this.renumber(id, order);
    });
  }

  private order(id: string): string[] {
    return this.db.all<{ id: string }>('SELECT id FROM playlist_items WHERE playlist_id = ? ORDER BY position', id).map((r) => r.id);
  }

  private renumber(id: string, order: string[]) {
    order.forEach((itemId, position) => this.db.run('UPDATE playlist_items SET position = ? WHERE id = ?', position, itemId));
    this.db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', this.now(), id);
  }
}
