import type { LyricsProvider } from '../src/lyrics/lyrics.ts';
import type { Fetch } from '../src/user/scrobbling.ts';
import type { FetchLike } from '../src/plugins/plugins.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, type Config } from '../src/core/config.ts';
import type { FileTags, TagReader } from '../src/library/tags.ts';
import { buildApp } from '../src/http/app.ts';
import { createServices, type ServiceOptions } from '../src/services.ts';

/** A whole server on an in-memory database, with a clock the test controls. */
export async function testServer(overrides: Partial<Config> = {}, options: { realTags?: boolean; lyricsProviders?: LyricsProvider[]; random?: () => number; fetch?: Fetch; pluginFetch?: FetchLike; pickTimeouts?: ServiceOptions['pickTimeouts'] } = {}) {
  const clock = { now: 1_800_000_000_000 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-test-'));
  const music = new FakeMusic(path.join(root, 'music'));
  const logs: string[] = [];
  const config = {
    ...loadConfig({}),
    logLevel: 'silent',
    adminPassword: 'first-password',
    dataDir: path.join(root, 'data'),
    musicDir: music.dir,
    // No web app, whatever has been built in the working copy.
    webDir: path.join(root, 'web'),
    ...overrides,
  };
  const services = createServices(config, {
    dbFile: ':memory:',
    now: () => clock.now,
    log: (m) => logs.push(m),
    // Real audio files (made with ffmpeg) are read with the real tag reader.
    ...(!options.realTags && { readTags: music.readTags }),
    // Never the real lyrics server from a test.
    lyricsProviders: options.lyricsProviders ?? [],
    ...(options.random && { random: options.random }),
    ...(options.pickTimeouts && { pickTimeouts: options.pickTimeouts }),
    // Never a real service from a test.
    // Plugins reach only what the test gives them.
    pluginFetch: options.pluginFetch ?? (async () => { throw new Error('a plugin in a test reached for the internet'); }),
    fetch: options.fetch ?? (async () => { throw new Error('a test reached for the internet'); }),
  });
  await services.accounts.ensureFirstAdmin();
  const app = await buildApp(services);

  const call = async (method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { ...(opts.token && { authorization: `Bearer ${opts.token}` }), ...opts.headers },
      ...(opts.body !== undefined && { payload: opts.body as object }),
    });
    return { status: res.statusCode, body: res.json() };
  };
  const login = async (username: string, password: string) => {
    const res = await call('POST', '/auth/login', { body: { username, password } });
    return res.body.token as string;
  };
  return { app, services, clock, call, login, music, logs };
}

/**
 * A music folder for tests. The "songs" are files of random bytes; what
 * their tags say is kept beside them, and the scanner is given `readTags`
 * to read it. So tests need no real audio and no ffmpeg.
 */
export class FakeMusic {
  readonly dir: string;
  /** How many times tags were read: shows what a scan had to look at. */
  reads = 0;
  private readonly tags = new Map<string, Partial<FileTags> | Error>();
  private mtime = 1_700_000_000;

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  private full(rel: string) {
    return path.join(this.dir, rel);
  }

  /** Adds or replaces a song. Returns its bytes' key, used to follow it when moved. */
  add(rel: string, tags: Partial<FileTags> | Error = {}, bytes = 4096) {
    fs.mkdirSync(path.dirname(this.full(rel)), { recursive: true });
    const content = Buffer.alloc(bytes);
    for (let i = 0; i < bytes; i++) content[i] = Math.floor(Math.random() * 256);
    fs.writeFileSync(this.full(rel), content);
    this.touch(rel);
    this.tags.set(rel, tags);
  }

  /** Changes what a song's tags say, as a tag editor would (the file changes too). */
  retag(rel: string, tags: Partial<FileTags>) {
    this.tags.set(rel, { ...(this.tags.get(rel) as Partial<FileTags>), ...tags });
    fs.appendFileSync(this.full(rel), 'x');
    this.touch(rel);
  }

  move(from: string, to: string) {
    fs.mkdirSync(path.dirname(this.full(to)), { recursive: true });
    fs.renameSync(this.full(from), this.full(to));
    this.tags.set(to, this.tags.get(from)!);
    this.tags.delete(from);
  }

  remove(rel: string) {
    fs.rmSync(this.full(rel));
  }

  file(rel: string, bytes: Uint8Array) {
    fs.mkdirSync(path.dirname(this.full(rel)), { recursive: true });
    fs.writeFileSync(this.full(rel), bytes);
  }

  private touch(rel: string) {
    this.mtime += 10;
    fs.utimesSync(this.full(rel), this.mtime, this.mtime);
  }

  readTags: TagReader = async (file) => {
    this.reads++;
    const rel = path.relative(this.dir, file).split(path.sep).join('/');
    const given = this.tags.get(rel) ?? {};
    if (given instanceof Error) throw given;
    const artists = given.artists ?? ['Unknown Artist'];
    return {
      title: path.basename(rel, path.extname(rel)),
      artists,
      albumArtist: artists[0]!,
      album: path.basename(path.dirname(rel)),
      trackNo: null,
      discNo: null,
      year: null,
      genres: [],
      composers: [],
      durationMs: 180_000,
      codec: 'MPEG 1 Layer 3',
      bitrate: 320_000,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      mbid: null,
      releaseMbid: null,
      picture: null,
      ...given,
    };
  };
}

export const PNG = (seed = 1) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, 2, 3]);
export const JPEG = (seed = 1) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seed, 2, 3]);
