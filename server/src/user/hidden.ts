// Songs a listener has hidden: never picked for them by autoplay, radio or mixes.
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';

export class Hidden {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number) {
    this.db = db;
    this.now = now;
  }

  ids(userId: string): Record<string, number> {
    return Object.fromEntries(
      this.db.all<{ id: string; at: number }>('SELECT track_id AS id, disliked_at AS at FROM track_dislikes WHERE user_id = ?', userId).map((r) => [r.id, r.at]),
    );
  }

  /** Hiding twice keeps the first time. */
  add(userId: string, trackId: string) {
    if (!this.db.get('SELECT 1 FROM tracks WHERE id = ?', trackId)) throw notFound('track');
    this.db.run('INSERT INTO track_dislikes (user_id, track_id, disliked_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', userId, trackId, this.now());
  }

  remove(userId: string, trackId: string) {
    this.db.run('DELETE FROM track_dislikes WHERE user_id = ? AND track_id = ?', userId, trackId);
  }
}
