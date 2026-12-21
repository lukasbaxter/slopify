// An address that keeps failing to sign in is guessing passwords. After
// enough failures in a short time it is answered nothing at all, also
// after a restart, until an admin lifts the block.
//
// An admin can also block an address by hand, name addresses that are never
// blocked, switch the automatic blocking off, and set how many failures it
// takes within how long (kept in the database; the environment gives the
// values a new server starts with).
//
// Addresses of private networks are never blocked by themselves: at home a whole
// household shares the server's trust, and behind a reverse proxy that is
// not set up as trusted everyone has the proxy's address, so one person's
// typos would lock everybody out, the admin included.
import type { Db } from '../core/db.ts';
import { isPrivate, plainAddress } from '../core/proxy.ts';

export interface BlockingSettings { auto: boolean; attempts: number; minutes: number }
const KEY = 'blocking';

export class Blocklist {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly defaults: BlockingSettings;
  private rules: BlockingSettings;
  private blocked = new Set<string>();
  private allowed = new Set<string>();
  private loadedAt = 0;
  private readonly failures = new Map<string, number[]>();

  /** `after`: failures that block, 0 for never. `minutes`: within how long. Both are what a new server starts with. */
  constructor(deps: { db: Db; now: () => number; log: (message: string) => void; after: number; minutes: number }) {
    this.db = deps.db;
    this.now = deps.now;
    this.log = deps.log;
    this.defaults = { auto: deps.after > 0, attempts: deps.after > 0 ? deps.after : 20, minutes: deps.minutes };
    this.rules = this.defaults;
    this.load();
  }

  private load() {
    this.blocked = new Set(this.db.all<{ address: string }>('SELECT address FROM blocked_addresses').map((r) => r.address));
    this.allowed = new Set(this.db.all<{ address: string }>('SELECT address FROM allowed_addresses').map((r) => r.address));
    const kept = this.db.get<{ value: string }>('SELECT value FROM server_state WHERE key = ?', KEY);
    this.rules = { ...this.defaults, ...(kept ? (JSON.parse(kept.value) as Partial<BlockingSettings>) : {}) };
    this.loadedAt = this.now();
  }

  /** Read again now and then: a block may have been lifted from the command line, which is another process. */
  private fresh() {
    if (Math.abs(this.now() - this.loadedAt) > 15_000) this.load();
  }

  isBlocked(address: string): boolean {
    this.fresh();
    return this.blocked.has(address) && !this.allowed.has(address);
  }

  settings(): BlockingSettings {
    this.fresh();
    return this.rules;
  }

  setSettings(next: Partial<BlockingSettings>): BlockingSettings {
    this.rules = { ...this.settings(), ...next };
    this.db.run('INSERT INTO server_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(this.rules));
    this.failures.clear();
    return this.rules;
  }

  /** Counts a failed sign-in. Returns true when this one got the address blocked. */
  failed(address: string, name: string): boolean {
    const { auto, attempts, minutes } = this.settings();
    if (!auto || this.blocked.has(address) || this.allowed.has(address) || !plainAddress(address) || isPrivate(address)) return false;
    const now = this.now();
    if (this.failures.size > 10_000) this.failures.clear();
    const recent = [...(this.failures.get(address) ?? []).filter((t) => now - t < minutes * 60_000), now];
    this.failures.set(address, recent);
    if (recent.length < attempts) return false;
    this.failures.delete(address);
    this.put(address, `${recent.length} failed sign-ins in ${minutes} minutes (last as "${name.slice(0, 64)}")`);
    return true;
  }

  private put(address: string, reason: string) {
    this.blocked.add(address);
    this.db.run('INSERT OR REPLACE INTO blocked_addresses (address, blocked_at, reason) VALUES (?, ?, ?)', address, this.now(), reason);
    this.log(`blocked ${address}: ${reason}`);
  }

  /** Blocks an address by hand. Returns the address as kept, or null when it is not an address. */
  block(address: string, reason: string): string | null {
    const plain = plainAddress(address);
    if (!plain) return null;
    this.fresh();
    this.put(plain, reason.trim().slice(0, 200) || 'Blocked by an admin');
    return plain;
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

  /** Names an address that is never blocked; a block on it is lifted. Returns it as kept, or null when it is not an address. */
  allow(address: string, note: string): string | null {
    const plain = plainAddress(address);
    if (!plain) return null;
    this.db.run('INSERT OR REPLACE INTO allowed_addresses (address, added_at, note) VALUES (?, ?, ?)', plain, this.now(), note.trim().slice(0, 200));
    this.allowed.add(plain);
    this.unblock(plain);
    return plain;
  }

  listAllowed() {
    return this.db.all<{ address: string; addedAt: number; note: string }>(
      'SELECT address, added_at AS addedAt, note FROM allowed_addresses ORDER BY added_at DESC');
  }

  disallow(address: string): boolean {
    this.allowed.delete(address);
    return this.db.run('DELETE FROM allowed_addresses WHERE address = ?', address) > 0;
  }
}
