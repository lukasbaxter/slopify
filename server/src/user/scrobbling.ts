// Sends plays on to Last.fm and to ListenBrainz (or what speaks its API:
// Koito, Maloja). A play waits in a queue until the service has taken it,
// so an outage loses nothing.
//
// A play is sent once enough of the song was heard: half of it, or four
// minutes. That is the rule both services ask for. Songs of thirty seconds
// or less are never sent.
import crypto from 'node:crypto';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { conflict, HttpError } from '../core/errors.ts';
import { VERSION } from '../core/version.ts';
import type { Plays } from './plays.ts';

type Service = 'lastfm' | 'listenbrainz';
export type Fetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>;

const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const MINUTE = 60_000;
/** A song still playing may yet be heard for long enough; after this it will not be. */
const DECIDED_AFTER_MS = 60 * MINUTE;
/** A play that could not be sent for this long is given up on. */
const GIVE_UP_MS = 14 * 86_400_000;

const unavailable = (what: string) => new HttpError(503, 'not_configured', `${what} is not set up on this server`);
const upstream = (message: string) => new HttpError(502, 'upstream_failed', message);

class Refused extends Error {
  /** The service says the link itself is no longer valid. */
  readonly unlinked: boolean;
  constructor(message: string, unlinked = false) {
    super(message);
    this.unlinked = unlinked;
  }
}

interface Waiting {
  id: number; user_id: string; service: Service; track_id: string; played_at: number; tries: number;
  secret: string; title: string; duration_ms: number; album: string; artist: string | null; mbid: string | null; listened_ms: number | null;
}

export class Scrobbling {
  private readonly db: Db;
  private readonly config: Config;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly fetch: Fetch;
  /** Last.fm links being made: the token the listener is allowing, per account. */
  private readonly pending = new Map<string, { token: string; expires: number }>();
  private timer: NodeJS.Timeout | null = null;
  private sending: Promise<void> | null = null;

  constructor(deps: { db: Db; config: Config; plays: Plays; now: () => number; log: (message: string) => void; fetch?: Fetch }) {
    this.db = deps.db;
    this.config = deps.config;
    this.now = deps.now;
    this.log = deps.log;
    this.fetch = deps.fetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000), redirect: 'error' }));
    deps.plays.listeners.push((userId, trackId, at) => this.queue(userId, trackId, at));
  }

  private get lastfmOn() {
    return !!(this.config.lastfmApiKey && this.config.lastfmApiSecret);
  }
  private get listenbrainzOn() {
    return !!this.config.listenbrainzUrl;
  }
  private on(service: Service) {
    return service === 'lastfm' ? this.lastfmOn : this.listenbrainzOn;
  }

  status(userId: string) {
    const links = new Map(
      this.db.all<{ service: Service; username: string | null }>('SELECT service, username FROM scrobble_links WHERE user_id = ?', userId).map((l) => [l.service, l]),
    );
    return {
      lastfm: { available: this.lastfmOn, username: (this.lastfmOn && links.get('lastfm')?.username) || null },
      listenbrainz: {
        available: this.listenbrainzOn,
        connected: this.listenbrainzOn && links.has('listenbrainz'),
        username: (this.listenbrainzOn && links.get('listenbrainz')?.username) || null,
      },
      waiting: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM scrobble_queue WHERE user_id = ?', userId)!.n,
    };
  }

  private link(userId: string, service: Service, username: string | null, secret: string) {
    this.db.run(
      `INSERT INTO scrobble_links (user_id, service, username, secret, linked_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, service) DO UPDATE SET username = excluded.username, secret = excluded.secret, linked_at = excluded.linked_at`,
      userId, service, username, secret, this.now(),
    );
  }

  unlink(userId: string, service: Service) {
    if (service === 'lastfm') this.pending.delete(userId);
    this.db.run('DELETE FROM scrobble_links WHERE user_id = ? AND service = ?', userId, service);
    return this.status(userId);
  }

  // --- Last.fm ---------------------------------------------------------------

  /** A signed Last.fm API call. Throws Refused with what Last.fm said. */
  private async lastfm(method: string, args: Record<string, string>, post: boolean): Promise<Record<string, any>> {
    const params: Record<string, string> = { ...args, method, api_key: this.config.lastfmApiKey };
    const signed = Object.keys(params).sort().map((k) => k + params[k]).join('') + this.config.lastfmApiSecret;
    const fields = new URLSearchParams({ ...params, api_sig: crypto.createHash('md5').update(signed, 'utf8').digest('hex'), format: 'json' });
    const res = post
      ? await this.fetch(LASTFM, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: fields.toString() })
      : await this.fetch(`${LASTFM}?${fields}`, { method: 'GET' });
    const data = (await res.json().catch(() => null)) as Record<string, any> | null;
    if (res.status === 200 && data && !data.error) return data;
    const code = Number(data?.error);
    // 9: the session key is no longer valid. 14: the token was not allowed yet.
    throw Object.assign(new Refused(`Last.fm: ${data?.message ?? `answered ${res.status}`}`, code === 9), { code });
  }

  async lastfmStart(userId: string): Promise<{ url: string }> {
    if (!this.lastfmOn) throw unavailable('Last.fm');
    let token: unknown;
    try {
      token = (await this.lastfm('auth.getToken', {}, false)).token;
    } catch (err) {
      throw upstream(`Could not start linking: ${(err as Error).message}`);
    }
    if (typeof token !== 'string' || !token) throw upstream('Last.fm gave no token');
    this.pending.set(userId, { token, expires: this.now() + 60 * MINUTE });
    return { url: `https://www.last.fm/api/auth/?${new URLSearchParams({ api_key: this.config.lastfmApiKey, token })}` };
  }

  async lastfmFinish(userId: string) {
    if (!this.lastfmOn) throw unavailable('Last.fm');
    const pending = this.pending.get(userId);
    if (!pending || pending.expires <= this.now()) throw conflict('Start linking Last.fm again');
    let session: { key?: string; name?: string } | undefined;
    try {
      session = (await this.lastfm('auth.getSession', { token: pending.token }, false)).session;
    } catch (err) {
      if ((err as { code?: number }).code === 14) throw conflict('Allow access on the Last.fm page first, then try again');
      throw upstream((err as Error).message);
    }
    if (!session?.key || !session.name) throw upstream('Last.fm gave no session');
    // Asked twice at once, or started anew meanwhile: only the current one counts.
    if (this.pending.get(userId) !== pending) throw conflict('Start linking Last.fm again');
    this.pending.delete(userId);
    this.link(userId, 'lastfm', session.name, session.key);
    return this.status(userId);
  }

  // --- ListenBrainz ------------------------------------------------------------

  private get lbHeaders() {
    return { 'content-type': 'application/json', 'user-agent': `Slopify/${VERSION}` };
  }

  async listenbrainzLink(userId: string, token: string) {
    if (!this.listenbrainzOn) throw unavailable('ListenBrainz');
    let username: string | null = null;
    try {
      const res = await this.fetch(`${this.config.listenbrainzUrl}/validate-token`, { method: 'GET', headers: { ...this.lbHeaders, authorization: `Token ${token}` } });
      const data = (await res.json().catch(() => null)) as { valid?: boolean; user_name?: string } | null;
      // Servers that only take listens (some Koito versions) have no such address: the token is taken as given.
      if (res.status === 200 && data?.valid === false) throw new Refused('That token is not valid there');
      if (res.status === 401 || res.status === 403) throw new Refused('That token is not valid there');
      if (res.status >= 500) throw upstream(`The server there answered ${res.status}`);
      username = (res.status === 200 && data?.user_name) || null;
    } catch (err) {
      if (err instanceof Refused) throw new HttpError(400, 'bad_request', err.message);
      if (err instanceof HttpError) throw err;
      throw upstream(`Could not reach the server there: ${(err as Error).message}`);
    }
    this.link(userId, 'listenbrainz', username, token);
    return this.status(userId);
  }

  // --- sending -------------------------------------------------------------------

  /** A play was made: it waits here for each service the account is linked to. */
  private queue(userId: string, trackId: string, at: number) {
    const links = this.db.all<{ service: Service }>('SELECT service FROM scrobble_links WHERE user_id = ?', userId);
    for (const { service } of links) {
      if (!this.on(service)) continue;
      this.db.run('INSERT INTO scrobble_queue (user_id, service, track_id, played_at, next_try_at) VALUES (?, ?, ?, ?, ?)', userId, service, trackId, at, at);
    }
  }

  private async send(w: Waiting) {
    const artist = w.artist ?? '';
    if (w.service === 'lastfm') {
      const result = await this.lastfm('track.scrobble', {
        sk: w.secret, artist, track: w.title, album: w.album,
        timestamp: String(Math.floor(w.played_at / 1000)), duration: String(Math.round(w.duration_ms / 1000)),
        ...(w.mbid && { mbid: w.mbid }),
      }, true);
      const ignored = Number(result.scrobbles?.['@attr']?.ignored);
      if (ignored > 0) this.log(`scrobble: Last.fm ignored "${w.title}"`);
      return;
    }
    const res = await this.fetch(`${this.config.listenbrainzUrl}/submit-listens`, {
      method: 'POST',
      headers: { ...this.lbHeaders, authorization: `Token ${w.secret}` },
      body: JSON.stringify({
        listen_type: 'single',
        payload: [{
          listened_at: Math.floor(w.played_at / 1000),
          track_metadata: {
            artist_name: artist, track_name: w.title, release_name: w.album,
            additional_info: { duration_ms: w.duration_ms, media_player: 'Slopify', submission_client: 'Slopify', submission_client_version: VERSION, ...(w.mbid && { recording_mbid: w.mbid }) },
          },
        }],
      }),
    });
    if (res.status === 401) throw new Refused('ListenBrainz: the token is no longer valid', true);
    // 400: it will never take this one; sending it again changes nothing.
    if (res.status === 400) return this.log(`scrobble: ListenBrainz refused "${w.title}"`);
    if (res.status < 200 || res.status >= 300) throw new Refused(`ListenBrainz answered ${res.status}`);
  }

  /** Sends what is due. One run at a time; a second call waits for the first. */
  flush(): Promise<void> {
    this.sending ??= this.sendDue().finally(() => (this.sending = null));
    return this.sending;
  }

  private async sendDue() {
    const now = this.now();
    const due = this.db.all<Waiting>(
      `SELECT q.id, q.user_id, q.service, q.track_id, q.played_at, q.tries, l.secret, t.title, t.duration_ms, t.mbid, al.title AS album,
              (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist,
              (SELECT p.listened_ms FROM plays p WHERE p.user_id = q.user_id AND p.track_id = q.track_id AND p.played_at = q.played_at) AS listened_ms
       FROM scrobble_queue q
       JOIN scrobble_links l ON l.user_id = q.user_id AND l.service = q.service
       JOIN tracks t ON t.id = q.track_id JOIN albums al ON al.id = t.album_id
       WHERE q.next_try_at <= ? ORDER BY q.played_at LIMIT 200`, now);
    const stopped = new Set<string>();
    for (const w of due) {
      const drop = () => this.db.run('DELETE FROM scrobble_queue WHERE id = ?', w.id);
      if (!this.on(w.service) || w.duration_ms <= 30_000 || !w.artist || !w.title) {
        drop();
        continue;
      }
      // Heard for long enough? A play whose listening time is not known (an older app) counts.
      const enough = w.listened_ms === null || w.listened_ms >= Math.min(w.duration_ms / 2, 4 * MINUTE);
      if (!enough) {
        if (now - w.played_at > DECIDED_AFTER_MS) drop();
        else this.db.run('UPDATE scrobble_queue SET next_try_at = ? WHERE id = ?', now + MINUTE, w.id);
        continue;
      }
      // A service that just failed is left alone for the rest of this run.
      if (stopped.has(`${w.user_id}:${w.service}`) || stopped.has(w.service)) continue;
      try {
        await this.send(w);
        drop();
      } catch (err) {
        this.log(`scrobble: ${(err as Error).message}`);
        if (err instanceof Refused && err.unlinked) {
          // Deleting the link deletes what waits for it.
          this.db.run('DELETE FROM scrobble_links WHERE user_id = ? AND service = ? AND secret = ?', w.user_id, w.service, w.secret);
          stopped.add(`${w.user_id}:${w.service}`);
          continue;
        }
        stopped.add(err instanceof Refused ? `${w.user_id}:${w.service}` : w.service);
        if (now - w.played_at > GIVE_UP_MS) drop();
        else {
          this.db.run('UPDATE scrobble_queue SET tries = tries + 1, next_try_at = ? WHERE id = ?', now + Math.min(6 * 60, 2 ** w.tries) * MINUTE, w.id);
          // Everything else waiting for the same place waits as long.
          this.db.run(
            'UPDATE scrobble_queue SET next_try_at = MAX(next_try_at, ?) WHERE service = ? AND (user_id = ? OR ?)',
            now + Math.min(6 * 60, 2 ** w.tries) * MINUTE, w.service, w.user_id, err instanceof Refused ? 0 : 1,
          );
        }
      }
    }
  }

  start() {
    this.timer = setInterval(() => void this.flush().catch((err) => this.log(`scrobble: ${(err as Error).message}`)), MINUTE);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
