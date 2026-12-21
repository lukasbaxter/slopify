// A record of changes to accounts and sign-ins, for the admin to read.
import type { Db } from '../core/db.ts';

const KEEP = 10_000;

export interface AuditEntry {
  event: string;
  actor?: { id: string; name: string } | null;
  target?: string | null;
  address?: string | null;
  /** Never a password, token or invitation code. */
  details?: Record<string, unknown>;
}

export class Audit {
  private readonly db: Db;
  private readonly now: () => number;
  private written = 0;

  constructor(db: Db, now: () => number) {
    this.db = db;
    this.now = now;
  }

  record(entry: AuditEntry) {
    this.db.run(
      'INSERT INTO audit_events (at, event, actor_id, actor_name, target, address, details) VALUES (?, ?, ?, ?, ?, ?, ?)',
      this.now(), entry.event, entry.actor?.id ?? null, entry.actor?.name ?? null, entry.target ?? null,
      entry.address ?? null, JSON.stringify(entry.details ?? {}),
    );
    // Only the newest are kept, checked now and then.
    if (++this.written % 500 === 0) {
      this.db.run('DELETE FROM audit_events WHERE id <= (SELECT MAX(id) FROM audit_events) - ?', KEEP);
    }
  }

  list(before: number | undefined, limit: number) {
    return this.db
      .all<{ id: number; at: number; event: string; actor_id: string | null; actor_name: string | null; target: string | null; address: string | null; details: string }>(
        'SELECT * FROM audit_events WHERE id < ? ORDER BY id DESC LIMIT ?',
        before ?? Number.MAX_SAFE_INTEGER, limit,
      )
      .map((r) => ({
        id: r.id,
        at: r.at,
        event: r.event,
        actor: r.actor_id && r.actor_name ? { id: r.actor_id, name: r.actor_name } : null,
        target: r.target,
        address: r.address,
        details: JSON.parse(r.details) as Record<string, unknown>,
      }));
  }
}
