// An address that keeps failing to sign in is guessing passwords. After
// enough failures in a short time it is answered nothing at all, also
// after a restart, until an admin lifts the block.
//
// Addresses of private networks are never blocked: at home a whole
// household shares the server's trust, and behind a reverse proxy that is
// not set up as trusted everyone has the proxy's address, so one person's
// typos would lock everybody out, the admin included.
import type { Db } from '../core/db.ts';
import { isPrivate, plainAddress } from '../core/proxy.ts';

export class Blocklist {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly after: number;
  private readonly windowMs: number;
  private blocked = new Set<string>();
  private loadedAt = 0;
  private readonly failures = new Map<string, number[]>();

  /** `after`: failures that block, 0 for never. `minutes`: within how long. */
  constructor(deps: { db: Db; now: () => number; log: (message: string) => void; after: number; minutes: number }) {
    this.db = deps.db;
    this.now = deps.now;
    this.log = deps.log;
    this.after = deps.after;
    this.windowMs = deps.minutes * 60_000;
    this.load();
  }

  private load() {
    this.blocked = new Set(this.db.all<{ address: string }>('SELECT address FROM blocked_addresses').map((r) => r.address));
    this.loadedAt = this.now();
  }

  isBlocked(address: string): boolean {
    // Read again now and then: a block may have been lifted from the command line, which is another process.
    if (Math.abs(this.now() - this.loadedAt) > 15_000) this.load();
    return this.blocked.has(address);
  }

  /** Counts a failed sign-in. Returns true when this one got the address blocked. */
  failed(address: string, name: string): boolean {
    if (this.after <= 0 || this.blocked.has(address) || !plainAddress(address) || isPrivate(address)) return false;
    const now = this.now();
    if (this.failures.size > 10_000) this.failures.clear();
    const recent = [...(this.failures.get(address) ?? []).filter((t) => now - t < this.windowMs), now];
    this.failures.set(address, recent);
    if (recent.length < this.after) return false;
    this.failures.delete(address);
    this.blocked.add(address);
    const reason = `${recent.length} failed sign-ins in ${Math.round(this.windowMs / 60_000)} minutes (last as "${name.slice(0, 64)}")`;
    this.db.run('INSERT OR IGNORE INTO blocked_addresses (address, blocked_at, reason) VALUES (?, ?, ?)', address, now, reason);
    this.log(`blocked ${address}: ${reason}`);
    return true;
  }

  list() {
    return this.db.all<{ address: string; blockedAt: number; reason: string }>(
      'SELECT address, blocked_at AS blockedAt, reason FROM blocked_addresses ORDER BY blocked_at DESC');
  }

  /** Lifts a block. False when the address was not blocked. */
  unblock(address: string): boolean {
    this.blocked.delete(address);
    this.failures.delete(address);
    return this.db.run('DELETE FROM blocked_addresses WHERE address = ?', address) > 0;
  }
}
