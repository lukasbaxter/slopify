// Public links to a song, an album or a playlist.
//
// What a stranger can learn here is kept small on purpose: a link that does
// not exist, one that has ended and one that has used up its plays all
// answer the same; nothing can be listed; and a link only ever reaches the
// songs it shares.
import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from '../auth/passwords.ts';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { badRequest, HttpError, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import type { Library } from '../library/library.ts';
import type { Prefs } from '../user/prefs.ts';

type Kind = 'track' | 'album' | 'playlist';
export interface ShareRow {
  id: string; user_id: string; token: string; kind: Kind; item_id: string; description: string; created_at: number; expires_at: number;
  allow_download: number; allow_original: number; password_hash: string | null; max_plays: number | null; play_count: number;
  view_count: number; last_accessed_at: number | null;
}
export interface ShareOptions {
  description?: string | undefined; expiresAt?: number | undefined; allowDownload?: boolean | undefined; allowOriginal?: boolean | undefined;
  password?: string | null | undefined; maxPlays?: number | null | undefined;
}
interface Actor { id: string; role: string }

/** A visitor's play may be streamed (and seeked in) for this long. */
export const PLAY_MS = 4 * 3_600_000;
/** A password, once given, opens the link for this long. */
export const UNLOCK_MS = 4 * 3_600_000;
const DAY = 86_400_000;

/** The one answer for every link that cannot be used. */
const gone = () => notFound('link');
export const locked = () => new HttpError(401, 'password_required', 'This link needs its password');

export class Shares {
  private readonly db: Db;
  private readonly config: Config;
  private readonly library: Library;
  private readonly prefs: Prefs;
  private readonly now: () => number;
  private readonly secret: Buffer;

  constructor(deps: { db: Db; config: Config; library: Library; prefs: Prefs; now: () => number }) {
    this.db = deps.db;
    this.config = deps.config;
    this.library = deps.library;
    this.prefs = deps.prefs;
    this.now = deps.now;
    // Signs the "password was given" cookie. Made once and kept.
    let stored = this.db.get<{ value: string }>("SELECT value FROM server_state WHERE key = 'share_secret'")?.value;
    if (!stored) {
      stored = crypto.randomBytes(32).toString('base64url');
      this.db.run("INSERT INTO server_state (key, value) VALUES ('share_secret', ?)", stored);
    }
    this.secret = Buffer.from(stored, 'base64url');
  }

  // --- for the owner -----------------------------------------------------------

  private defaults(userId: string) {
    const d = (this.prefs.get(userId).shareDefaults ?? {}) as Record<string, unknown>;
    const days = Number(d.expiryDays);
    return {
      expiryDays: Number.isFinite(days) && days >= 1 ? Math.min(days, this.config.shareMaxDays) : Math.min(7, this.config.shareMaxDays),
      allowDownload: d.allowDownload === true,
      allowOriginal: d.allowOriginal === true,
      showSharedBy: d.showSharedBy !== false,
      maxPlays: Number.isInteger(d.maxPlays) && (d.maxPlays as number) >= 1 ? (d.maxPlays as number) : null,
    };
  }

  private checkExpiry(at: number): number {
    const now = this.now();
    if (!(at > now)) throw badRequest('A link must end in the future');
    // A minute of grace for a device whose clock runs ahead.
    if (at > now + this.config.shareMaxDays * DAY + 60_000) throw badRequest(`A link can last at most ${this.config.shareMaxDays} days`);
    return at;
  }

  /** The songs a link shares, as they are in the library now. */
  trackIds(row: Pick<ShareRow, 'kind' | 'item_id' | 'user_id'>): string[] {
    const ids = (sql: string, ...params: string[]) => this.db.all<{ id: string }>(sql, ...params).map((r) => r.id);
    if (row.kind === 'track') return ids('SELECT id FROM tracks WHERE id = ? AND missing_since IS NULL', row.item_id);
    if (row.kind === 'album') {
      return ids('SELECT id FROM tracks WHERE album_id = ? AND missing_since IS NULL ORDER BY COALESCE(disc_no, 1), track_no, path', row.item_id);
    }
    return ids(
      `SELECT i.track_id AS id FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id JOIN tracks t ON t.id = i.track_id
       WHERE p.id = ? AND p.user_id = ? AND t.missing_since IS NULL ORDER BY i.position`, row.item_id, row.user_id);
  }

  private describe(row: Pick<ShareRow, 'kind' | 'item_id' | 'user_id'>): { title: string; subtitle: string | null; art: string | null } | null {
    if (row.kind === 'track') {
      const [t] = this.library.tracks([row.item_id]);
      return t ? { title: t.title, subtitle: t.artists.map((a) => a.name).join(', '), art: t.art } : null;
    }
    if (row.kind === 'album') {
      const [a] = this.library.albumsByIds([row.item_id]);
      return a ? { title: a.title, subtitle: a.artist.name, art: a.art } : null;
    }
    const p = this.db.get<{ name: string }>('SELECT name FROM playlists WHERE id = ? AND user_id = ?', row.item_id, row.user_id);
    if (!p) return null;
    const [first] = this.library.tracks(this.trackIds(row).slice(0, 1));
    return { title: p.name, subtitle: null, art: first?.art ?? null };
  }

  private doc(row: ShareRow) {
    const about = this.describe(row);
    const owner = this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', row.user_id);
    const path = `/share/${row.token}`;
    return {
      id: row.id, url: this.config.publicUrl ? `${this.config.publicUrl}${path}` : path, token: row.token, kind: row.kind, itemId: row.item_id,
      title: about?.title ?? null, subtitle: about?.subtitle ?? null, art: about?.art ?? null,
      description: row.description, createdAt: row.created_at, expiresAt: row.expires_at,
      allowDownload: !!row.allow_download, allowOriginal: !!row.allow_original, hasPassword: !!row.password_hash,
      maxPlays: row.max_plays, playCount: row.play_count, viewCount: row.view_count, lastAccessedAt: row.last_accessed_at,
      owner: { id: row.user_id, name: owner?.name ?? '' },
    };
  }

  private mine(actor: Actor, id: string): ShareRow {
    const row = this.db.get<ShareRow>('SELECT * FROM shares WHERE id = ?', id);
    if (!row || (row.user_id !== actor.id && actor.role !== 'admin')) throw notFound('link');
    return row;
  }

  async create(userId: string, input: ShareOptions & { kind: Kind; itemId: string }) {
    if (!this.config.sharing) throw new HttpError(403, 'sharing_off', 'Public links are turned off on this server');
    const target = { kind: input.kind, item_id: input.itemId, user_id: userId };
    // A playlist must be the sharer's own; describe() looks it up that way.
    if (!this.describe(target)) throw notFound(input.kind);
    const d = this.defaults(userId);
    const now = this.now();
    const id = newId();
    this.db.run(
      `INSERT INTO shares (id, user_id, token, kind, item_id, description, created_at, expires_at, allow_download, allow_original, password_hash, max_plays)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, userId, crypto.randomBytes(32).toString('base64url'), input.kind, input.itemId, (input.description ?? '').trim(), now,
      input.expiresAt !== undefined ? this.checkExpiry(input.expiresAt) : now + d.expiryDays * DAY,
      (input.allowDownload ?? d.allowDownload) ? 1 : 0, (input.allowOriginal ?? d.allowOriginal) ? 1 : 0,
      input.password ? await hashPassword(input.password) : null,
      input.maxPlays !== undefined ? input.maxPlays : d.maxPlays,
    );
    this.sweep();
    return this.doc(this.db.get<ShareRow>('SELECT * FROM shares WHERE id = ?', id)!);
  }

  list(userId: string) {
    return this.db.all<ShareRow>('SELECT * FROM shares WHERE user_id = ? ORDER BY created_at DESC, id', userId).map((r) => this.doc(r));
  }

  listAll(filter: { userId?: string | undefined; kind?: Kind | undefined }) {
    return this.db
      .all<ShareRow>(
        'SELECT * FROM shares WHERE (? IS NULL OR user_id = ?) AND (? IS NULL OR kind = ?) ORDER BY created_at DESC, id',
        filter.userId ?? null, filter.userId ?? null, filter.kind ?? null, filter.kind ?? null,
      )
      .map((r) => this.doc(r));
  }

  async update(actor: Actor, id: string, patch: ShareOptions) {
    const row = this.mine(actor, id);
    const password = patch.password === undefined ? row.password_hash : patch.password ? await hashPassword(patch.password) : null;
    this.db.run(
      'UPDATE shares SET description = ?, expires_at = ?, allow_download = ?, allow_original = ?, password_hash = ?, max_plays = ? WHERE id = ?',
      patch.description !== undefined ? patch.description.trim() : row.description,
      patch.expiresAt !== undefined ? this.checkExpiry(patch.expiresAt) : row.expires_at,
      (patch.allowDownload ?? !!row.allow_download) ? 1 : 0, (patch.allowOriginal ?? !!row.allow_original) ? 1 : 0,
      password, patch.maxPlays !== undefined ? patch.maxPlays : row.max_plays, id,
    );
    return this.doc(this.db.get<ShareRow>('SELECT * FROM shares WHERE id = ?', id)!);
  }

  delete(actor: Actor, id: string) {
    this.mine(actor, id);
    this.db.run('DELETE FROM shares WHERE id = ?', id);
  }

  /** Links that have ended are removed, and plays too old to be streamed. */
  sweep() {
    const now = this.now();
    this.db.run('DELETE FROM shares WHERE expires_at <= ?', now);
    this.db.run('DELETE FROM share_plays WHERE created_at < ?', now - PLAY_MS);
  }

  // --- for visitors --------------------------------------------------------------

  /** The cookie that says "the password was given": its name and what it must hold. */
  cookie(row: ShareRow): { name: string; value: string } {
    return {
      name: `slps_${crypto.createHash('sha256').update(row.token).digest('hex').slice(0, 12)}`,
      // Bound to the password as it is now: changing the password closes the link again.
      value: crypto.createHmac('sha256', this.secret).update(`${row.token}:${row.password_hash}`).digest('base64url'),
    };
  }

  /**
   * A link a visitor may use now. `cookies` is what the visitor sent.
   * `streaming`: a play that has started may finish even when it was the
   * link's last allowed play.
   */
  open(token: string, cookies: Record<string, string>, options: { streaming?: boolean; unlocking?: boolean } = {}): ShareRow {
    const row = this.config.sharing ? this.db.get<ShareRow>('SELECT * FROM shares WHERE token = ?', token) : undefined;
    if (!row || row.expires_at <= this.now()) throw gone();
    if (!options.streaming && row.max_plays !== null && row.play_count >= row.max_plays) throw gone();
    if (!this.trackIds(row).length) throw gone();
    if (row.password_hash && !options.unlocking) {
      const want = Buffer.from(this.cookie(row).value);
      const have = Buffer.from(cookies[this.cookie(row).name] ?? '');
      if (have.length !== want.length || !crypto.timingSafeEqual(have, want)) throw locked();
    }
    return row;
  }

  async unlock(row: ShareRow, password: string): Promise<boolean> {
    return !!row.password_hash && verifyPassword(row.password_hash, password);
  }

  /** What a visitor sees. Counts a view. */
  view(row: ShareRow) {
    const about = this.describe(row);
    if (!about) throw gone();
    this.db.run('UPDATE shares SET view_count = view_count + 1, last_accessed_at = ? WHERE id = ?', this.now(), row.id);
    const owner = this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', row.user_id);
    return {
      kind: row.kind, ...about, description: row.description,
      sharedBy: this.defaults(row.user_id).showSharedBy ? (owner?.name ?? null) : null,
      expiresAt: row.expires_at, allowDownload: !!row.allow_download, allowOriginal: !!row.allow_original,
      tracks: this.library.tracks(this.trackIds(row)),
    };
  }

  /** A link reaches the songs it shares and no others. */
  has(row: ShareRow, trackId: string) {
    if (!this.trackIds(row).includes(trackId)) throw gone();
  }

  /** A visitor presses play. Counts it, unless the link's plays are used up. */
  startPlay(row: ShareRow, trackId: string): string {
    this.has(row, trackId);
    const now = this.now();
    const counted = this.db.run(
      'UPDATE shares SET play_count = play_count + 1, last_accessed_at = ? WHERE id = ? AND expires_at > ? AND (max_plays IS NULL OR play_count < max_plays)',
      now, row.id, now,
    );
    if (!counted) throw gone();
    const id = crypto.randomBytes(18).toString('base64url');
    this.db.run('INSERT INTO share_plays (id, share_id, track_id, created_at) VALUES (?, ?, ?, ?)', id, row.id, trackId, now);
    return id;
  }

  /** Whether a stream request belongs to a play that was started. */
  checkPlay(row: ShareRow, trackId: string, playId: string) {
    const play = this.db.get<{ created_at: number }>('SELECT created_at FROM share_plays WHERE id = ? AND share_id = ? AND track_id = ?', playId, row.id, trackId);
    if (!play || this.now() - play.created_at > PLAY_MS) throw gone();
  }
}

/** Where else to look for a song: a search on each service. Made here; nothing is asked of anyone. */
export function searchLinks(track: { title: string; artist: string; album: string }) {
  const song = encodeURIComponent(`${track.artist} ${track.title}`.trim());
  const album = encodeURIComponent(`${track.artist} ${track.album}`.trim());
  const both = (make: (q: string) => string) => ({ track: make(song), album: make(album) });
  return {
    spotify: both((q) => `https://open.spotify.com/search/${q}`),
    appleMusic: both((q) => `https://music.apple.com/search?term=${q}`),
    youtubeMusic: both((q) => `https://music.youtube.com/search?q=${q}`),
    tidal: both((q) => `https://tidal.com/search?q=${q}`),
    deezer: both((q) => `https://www.deezer.com/search/${q}`),
    amazonMusic: both((q) => `https://music.amazon.com/search/${q}`),
  };
}
