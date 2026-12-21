// Accounts and sign-ins. No HTTP in here: the routes call these functions,
// and so does the command line (password reset).
import crypto from 'node:crypto';
import type { DeviceKind, Role } from '@slopify/contract';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { badRequest, conflict, forbidden, notFound, tooMany, unauthorized } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { hashPassword, temporaryPassword, verifyPassword } from './passwords.ts';

export interface Account {
  id: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  avatar: string | null;
}

interface UserRow {
  id: string;
  name: string;
  role: Role;
  must_change_password: number;
  password_hash: string;
  created_at: number;
  last_seen_at: number | null;
  avatar: string | null;
}

const toAccount = (r: UserRow): Account => ({
  id: r.id,
  name: r.name,
  role: r.role,
  mustChangePassword: r.must_change_password === 1,
  avatar: r.avatar ?? null,
});

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const MINUTE = 60_000;
const INVITE_MS = 7 * 86_400_000;
/** The end date stored for sign-ins that never end (the year 9999). */
const NEVER = 253_402_300_799_000;
/** Programs, not people: their sign-ins stay until removed. */
const unattended = (kind: string) => kind === 'service' || kind === 'household';

export class Accounts {
  private readonly db: Db;
  private readonly config: Config;
  private readonly now: () => number;
  /** Wrong-password times per "address|name", for the rate limit. */
  private readonly misses = new Map<string, number[]>();
  // Checked when the name does not exist, so a sign-in attempt costs one
  // hash either way and timing does not reveal which names exist.
  private readonly dummyHash = hashPassword('slopify-timing-dummy');

  constructor(db: Db, config: Config, now: () => number = Date.now) {
    this.db = db;
    this.config = config;
    this.now = now;
  }

  /**
   * Creates the first admin when there are no accounts. Returns the password
   * to print when one was generated.
   */
  async ensureFirstAdmin(): Promise<{ name: string; generatedPassword: string | null } | null> {
    if (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n > 0) return null;
    const generated = this.config.adminPassword ? null : temporaryPassword();
    const password = this.config.adminPassword || generated!;
    this.insertUser(this.config.adminUser, await hashPassword(password), 'admin', generated !== null);
    return { name: this.config.adminUser, generatedPassword: generated };
  }

  // --- signing in -------------------------------------------------------

  async login(input: {
    username: string;
    password: string;
    device: string;
    kind: DeviceKind;
    address: string;
  }): Promise<{ token: string; user: Account }> {
    // Counted per address and name together, so someone guessing from
    // elsewhere cannot lock the real owner out.
    const key = `${input.address}|${input.username.toLowerCase()}`;
    const miss = this.attempt(key);

    const row = this.db.get<UserRow>('SELECT * FROM users WHERE name = ?', input.username);
    const ok = await verifyPassword(row ? row.password_hash : await this.dummyHash, input.password);
    if (!row || !ok) {
      miss();
      throw unauthorized('Wrong username or password');
    }
    this.misses.delete(key);

    this.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', this.now(), row.id);
    return { token: this.issueToken(row.id, input.device, input.kind), user: toAccount(row) };
  }

  /** Too many tries from one place: refuse. Otherwise returns a function that counts a miss. */
  private attempt(key: string): () => void {
    const recent = (this.misses.get(key) ?? []).filter((t) => this.now() - t < MINUTE);
    if (recent.length >= this.config.loginAttemptsPerMinute) {
      throw tooMany('Too many attempts. Try again in a minute.');
    }
    return () => {
      if (this.misses.size > 10_000) this.misses.clear();
      this.misses.set(key, [...recent, this.now()]);
    };
  }

  /** When a sign-in made at `createdAt` and used now ends. */
  private expiry(kind: string, createdAt: number): number {
    if (unattended(kind)) return NEVER;
    const idle = this.now() + this.config.tokenIdleMs;
    return this.config.tokenMaxMs ? Math.min(idle, createdAt + this.config.tokenMaxMs) : idle;
  }

  private issueToken(userId: string, device: string, kind: DeviceKind): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = this.now();
    this.db.run(
      `INSERT INTO tokens (id, token_hash, user_id, device, kind, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(), sha256(token), userId, device, kind, now, now, this.expiry(kind, now),
    );
    return token;
  }

  /** An invitation code, shown once. */
  createInvite(byUserId: string): { invite: string; expiresAt: number } {
    const now = this.now();
    this.db.run('DELETE FROM invites WHERE expires_at <= ?', now);
    const invite = crypto.randomBytes(18).toString('base64url');
    this.db.run(
      'INSERT INTO invites (code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)',
      sha256(invite), byUserId, now, now + INVITE_MS,
    );
    return { invite, expiresAt: now + INVITE_MS };
  }

  /** Makes an account from an invitation and signs it in. */
  async register(input: {
    invite: string;
    username: string;
    password: string;
    device: string;
    kind: DeviceKind;
    address: string;
  }): Promise<{ token: string; user: Account }> {
    const miss = this.attempt(`register|${input.address}`);
    const hash = sha256(input.invite);
    const valid = () => !!this.db.get('SELECT 1 FROM invites WHERE code_hash = ? AND expires_at > ?', hash, this.now());
    const taken = () => !!this.db.get('SELECT 1 FROM users WHERE name = ?', input.username);
    if (!valid()) {
      miss();
      throw badRequest('That invitation is not valid, or has expired');
    }
    if (taken()) throw conflict('That name is taken');
    const passwordHash = await hashPassword(input.password);
    // Checked again after the hash: someone else may have used the invitation
    // or taken the name meanwhile. It is used up in the same transaction the
    // account is made in: one invitation, one account.
    return this.db.transaction(() => {
      if (!valid()) throw badRequest('That invitation is not valid, or has expired');
      if (taken()) throw conflict('That name is taken');
      const id = this.insertUser(input.username, passwordHash, 'user', false);
      this.db.run('DELETE FROM invites WHERE code_hash = ?', hash);
      return { token: this.issueToken(id, input.device, input.kind), user: toAccount(this.mustFind(id)) };
    });
  }

  /**
   * A sign-in to an account for a home controller. One per account and
   * device name: asking again replaces the old one (the token is not kept,
   * so it cannot be shown twice).
   */
  householdToken(userId: string, device: string): string {
    this.mustFind(userId);
    const name = `${device} (household)`;
    return this.db.transaction(() => {
      this.db.run("DELETE FROM tokens WHERE user_id = ? AND device = ? AND kind = 'household'", userId, name);
      return this.issueToken(userId, name, 'household');
    });
  }

  /** Who a token belongs to, or null when it is unknown or expired. */
  userForToken(token: string): { user: Account; tokenId: string } | null {
    const now = this.now();
    const row = this.db.get<UserRow & { token_id: string; token_seen: number; token_made: number; token_kind: string; expires_at: number }>(
      `SELECT u.*, t.id AS token_id, t.last_seen_at AS token_seen, t.created_at AS token_made, t.kind AS token_kind, t.expires_at
       FROM tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
      sha256(token),
    );
    if (!row) return null;
    if (row.expires_at <= now) {
      this.db.run('DELETE FROM tokens WHERE id = ?', row.token_id);
      return null;
    }
    // Using a sign-in pushes its end date out, up to its longest life.
    // Written at most once a minute: a phone playing music makes many
    // requests per song.
    if (now - row.token_seen > MINUTE) {
      this.db.run(
        'UPDATE tokens SET last_seen_at = ?, expires_at = ? WHERE id = ?',
        now, this.expiry(row.token_kind, row.token_made), row.token_id,
      );
      this.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now, row.id);
    }
    return { user: toAccount(row), tokenId: row.token_id };
  }

  /** Who a sign-in belongs to, by its id (not its secret token). Used by stream tickets. */
  userForTokenId(tokenId: string): { user: Account; tokenId: string } | null {
    const row = this.db.get<UserRow>(
      `SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.expires_at > ?`,
      tokenId, this.now(),
    );
    return row ? { user: toAccount(row), tokenId } : null;
  }

  logout(tokenId: string) {
    this.db.run('DELETE FROM tokens WHERE id = ?', tokenId);
  }

  async changePassword(user: Account, tokenId: string, current: string | undefined, password: string) {
    const row = this.mustFind(user.id);
    if (!row.must_change_password) {
      if (!current || !(await verifyPassword(row.password_hash, current))) {
        throw unauthorized('Current password is wrong');
      }
    }
    const hash = await hashPassword(password);
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hash, user.id);
      // Every other sign-in of the account ends; this one stays.
      this.db.run('DELETE FROM tokens WHERE user_id = ? AND id != ?', user.id, tokenId);
    });
  }

  listDevices(userId: string, currentTokenId: string) {
    return this.db
      .all<{ id: string; device: string; kind: DeviceKind; created_at: number; last_seen_at: number; expires_at: number }>(
        `SELECT id, device, kind, created_at, last_seen_at, expires_at FROM tokens
         WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`,
        userId, this.now(),
      )
      .map((t) => ({
        id: t.id,
        name: t.device,
        kind: t.kind,
        createdAt: t.created_at,
        lastSeenAt: t.last_seen_at,
        expiresAt: t.expires_at >= NEVER ? null : t.expires_at,
        current: t.id === currentTokenId,
      }));
  }

  revokeDevice(userId: string, tokenId: string) {
    if (this.db.run('DELETE FROM tokens WHERE id = ? AND user_id = ?', tokenId, userId) === 0) {
      throw notFound('device');
    }
  }

  /** Ends every other sign-in of the account. Returns how many. */
  revokeOtherDevices(userId: string, keepTokenId: string): number {
    return this.db.run('DELETE FROM tokens WHERE user_id = ? AND id != ?', userId, keepTokenId);
  }

  setAvatar(userId: string, art: string | null): Account {
    this.db.run('UPDATE users SET avatar = ? WHERE id = ?', art, userId);
    return toAccount(this.mustFind(userId));
  }

  // --- managing accounts (admins, and the command line) ------------------

  listUsers() {
    return this.db.all<UserRow>('SELECT * FROM users ORDER BY name').map((r) => ({
      ...toAccount(r),
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    }));
  }

  async createUser(name: string, role: Role): Promise<{ user: Account; temporaryPassword: string }> {
    if (this.db.get('SELECT 1 FROM users WHERE name = ?', name)) throw conflict('That name is taken');
    const password = temporaryPassword();
    const id = this.insertUser(name, await hashPassword(password), role, true);
    return { user: toAccount(this.mustFind(id)), temporaryPassword: password };
  }

  setRole(id: string, role: Role): Account {
    const row = this.mustFind(id);
    if (row.role === 'admin' && role !== 'admin') this.refuseIfLastAdmin();
    this.db.run('UPDATE users SET role = ? WHERE id = ?', role, id);
    return toAccount({ ...row, role });
  }

  /** New temporary password; the account is signed out everywhere. */
  async resetPassword(id: string): Promise<{ user: Account; temporaryPassword: string }> {
    const row = this.mustFind(id);
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hash, id);
      this.db.run('DELETE FROM tokens WHERE user_id = ?', id);
    });
    return { user: toAccount({ ...row, must_change_password: 1 }), temporaryPassword: password };
  }

  /** The same, by name. Used by `slopify reset-password`. */
  async resetPasswordByName(name: string) {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE name = ?', name);
    if (!row) throw notFound('account');
    return this.resetPassword(row.id);
  }

  deleteUser(id: string) {
    const row = this.mustFind(id);
    if (row.role === 'admin') this.refuseIfLastAdmin();
    // Tables that belong to a user reference users(id) ON DELETE CASCADE,
    // so this one statement removes everything of theirs.
    this.db.run('DELETE FROM users WHERE id = ?', id);
  }

  // --- helpers ----------------------------------------------------------

  private insertUser(name: string, hash: string, role: Role, mustChange: boolean): string {
    const id = newId();
    this.db.run(
      `INSERT INTO users (id, name, password_hash, role, must_change_password, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id, name, hash, role, mustChange ? 1 : 0, this.now(),
    );
    return id;
  }

  private mustFind(id: string): UserRow {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    if (!row) throw notFound('account');
    return row;
  }

  private refuseIfLastAdmin() {
    const admins = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")!.n;
    if (admins <= 1) throw forbidden('last_admin', 'This is the only admin. Make someone else an admin first.');
  }
}
