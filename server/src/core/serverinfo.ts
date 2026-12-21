// What the server knows about itself: its id and name, and the addresses
// it can be reached at. The phone app keeps two addresses, one for at home
// and one for away, and must be sure that what answers at the home address
// is this very server before it sends its sign-in there: that is the proof.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { calledHost, parseNetworks, type ProxySettings } from './proxy.ts';

const MAX_ORIGINS = 5;
const ORIGIN_KEPT_MS = 30 * 86_400_000;
const HOUR = 3_600_000;

export class ServerInfo {
  private readonly db: Db;
  private readonly config: Config;
  private readonly now: () => number;
  private readonly proxy: ProxySettings;
  /** https addresses people have reached the server at, and when last. */
  private origins: Record<string, number>;

  constructor(db: Db, config: Config, now: () => number) {
    this.db = db;
    this.config = config;
    this.now = now;
    this.proxy = { proxies: parseNetworks(config.trustedProxies), hops: config.trustedProxyHops, header: config.trustedProxyHeader };
    try {
      this.origins = JSON.parse(this.state('public_origins') ?? '{}') as Record<string, number>;
    } catch {
      this.origins = {};
    }
  }

  private state(key: string): string | null {
    return this.db.get<{ value: string }>('SELECT value FROM server_state WHERE key = ?', key)?.value ?? null;
  }

  private keep(key: string, value: string) {
    this.db.run('INSERT INTO server_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  /** A value made once and kept: random bytes as hex. */
  private made(key: string, bytes: number): string {
    let value = this.state(key);
    if (!value) this.keep(key, (value = crypto.randomBytes(bytes).toString('hex')));
    return value;
  }

  /** Stays the same for as long as the server keeps its data: how an app tells this server from another. */
  get id(): string {
    return this.made('server_id', 16);
  }

  get name(): string {
    return this.config.serverName || `Slopify on ${os.hostname()}`;
  }

  /** The server's address on the home network: as set, else worked out; null in a container, which cannot know. */
  get lanUrl(): string | null {
    if (this.config.lanUrl) return this.config.lanUrl;
    if (fs.existsSync('/.dockerenv')) return null;
    for (const list of Object.values(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === 'IPv4' && !net.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(net.address)) return `http://${net.address}:${this.config.port}`;
      }
    }
    return null;
  }

  /** The https addresses the server is known to be reached at, the one set by the admin first. */
  publicUrls(): string[] {
    const fresh = Object.entries(this.origins).filter(([, at]) => this.now() - at < ORIGIN_KEPT_MS).sort((a, b) => b[1] - a[1]).map(([origin]) => origin);
    return [...new Set([...(this.config.publicUrl ? [this.config.publicUrl] : []), ...fresh])].slice(0, MAX_ORIGINS);
  }

  /**
   * Notes the address a signed-in request came in at, when that is https on
   * a real host name: that is how the server learns what it is called
   * from outside without being told.
   */
  seen(req: FastifyRequest): void {
    if (!req.viaHttps) return;
    const host = calledHost(req.socket.remoteAddress, req.headers, this.proxy);
    const name = host.replace(/:\d+$/, '');
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name) || /^[\d.]+$/.test(name) || name.endsWith('.local')) return;
    const origin = `https://${host}`;
    const now = this.now();
    if (now - (this.origins[origin] ?? 0) < HOUR) return;
    this.origins[origin] = now;
    const kept = Object.entries(this.origins).filter(([, at]) => now - at < ORIGIN_KEPT_MS).sort((a, b) => b[1] - a[1]).slice(0, MAX_ORIGINS);
    this.origins = Object.fromEntries(kept);
    this.keep('public_origins', JSON.stringify(this.origins));
  }

  /** The secret an account's app shares with this server, to recognise it by. */
  keyFor(userId: string): string {
    return crypto.createHmac('sha256', Buffer.from(this.made('address_secret', 32), 'hex')).update(`shell:${userId}`).digest('hex');
  }

  /** The answer to "prove you are my server": only this server can work it out. */
  proof(userId: string, nonce: string): string {
    return crypto.createHmac('sha256', Buffer.from(this.keyFor(userId), 'hex')).update(nonce).digest('hex');
  }
}
