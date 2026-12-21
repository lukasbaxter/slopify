// Settings the apps keep per account: one JSON object, changed key by key.
import type { Db } from '../core/db.ts';
import { badRequest } from '../core/errors.ts';

const MAX_BYTES = 64 * 1024;

export class Prefs {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number) {
    this.db = db;
    this.now = now;
  }

  get(userId: string): Record<string, unknown> {
    const row = this.db.get<{ json: string }>('SELECT json FROM prefs WHERE user_id = ?', userId);
    return row ? JSON.parse(row.json) : {};
  }

  /** Sets the keys given; a key given as null is removed. */
  patch(userId: string, changes: Record<string, unknown>): Record<string, unknown> {
    return this.db.transaction(() => {
      const next = { ...this.get(userId), ...changes };
      for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
      const json = JSON.stringify(next);
      if (Buffer.byteLength(json) > MAX_BYTES) throw badRequest('Settings can hold at most 64 KB');
      this.db.run(
        `INSERT INTO prefs (user_id, json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
        userId, json, this.now(),
      );
      return next;
    });
  }
}
