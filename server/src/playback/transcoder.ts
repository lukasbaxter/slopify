// Makes the streams: one ffmpeg per (song, variant) writes 4-second HLS
// segments into the cache, and everyone after reuses them.
//
// The cache has one size limit (CACHE_MAX_GB). When it is passed, the
// variants that were used longest ago are deleted until it fits.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Busy, ffmpeg, finished, type FfmpegPool } from './ffmpeg.ts';
import {
  countSegments, isLossless, parseVariant, PROFILES, SEGMENT_SECONDS,
} from './profiles.ts';

/** Segments written before a song counts as startable. */
const RUNWAY = 1;
const START_TIMEOUT_MS = 30_000;
const SEGMENT_WAIT_MS = 30_000;
const WARM_AT_ONCE = 2;
const WARM_QUEUE_MAX = 60;

export interface TranscoderDeps {
  cacheDir: string;
  maxBytes: number;
  pool: FfmpegPool;
  log: (message: string) => void;
  /** Where a song's file is, or null when it is gone. */
  fileOf: (trackId: string) => Promise<string | null>;
}

interface Entry {
  dir: string;
  bytes: number;
  usedAt: number;
}

export class Transcoder {
  private readonly deps: TranscoderDeps;
  private readonly root: string;
  /** Resolves when the variant can start playing. */
  private readonly starting = new Map<string, Promise<void>>();
  /** Resolves when its ffmpeg has exited. */
  private readonly finishing = new Map<string, Promise<void>>();
  private readonly joining = new Map<string, Promise<string>>();
  private readonly warmQueue: { id: string; variant: string }[] = [];
  private warming = 0;
  /** Finished variants in the cache, for the size limit. Filled by `load`. */
  private readonly entries = new Map<string, Entry>();
  private totalBytes = 0;
  private trimming: Promise<void> | null = null;

  constructor(deps: TranscoderDeps) {
    this.deps = deps;
    this.root = path.join(deps.cacheDir, 'transcodes');
  }

  dirOf(id: string, variant: string) {
    return path.join(this.root, id, variant);
  }

  isDone(id: string, variant: string) {
    return fs.existsSync(path.join(this.dirOf(id, variant), 'done'));
  }

  isRunning(id: string, variant: string) {
    return this.starting.has(`${id}:${variant}`) || this.finishing.has(`${id}:${variant}`);
  }

  whenFinished(id: string, variant: string): Promise<void> {
    return this.finishing.get(`${id}:${variant}`) ?? Promise.resolve();
  }

  get usage() {
    return { bytes: this.totalBytes, maxBytes: this.deps.maxBytes, variants: this.entries.size };
  }

  /**
   * Reads what is already in the cache, at start. Folders without a "done"
   * marker are leftovers of an encode that was cut off; they are removed.
   */
  async load() {
    for (const id of await fsp.readdir(this.root).catch(() => [])) {
      for (const variant of await fsp.readdir(path.join(this.root, id)).catch(() => [])) {
        const dir = path.join(this.root, id, variant);
        const done = await fsp.stat(path.join(dir, 'done')).catch(() => null);
        if (!done) {
          await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        this.remember(`${id}:${variant}`, dir, await folderBytes(dir), done.mtimeMs);
      }
    }
    await this.trim();
  }

  private remember(key: string, dir: string, bytes: number, usedAt: number) {
    this.totalBytes += bytes - (this.entries.get(key)?.bytes ?? 0);
    this.entries.set(key, { dir, bytes, usedAt });
  }

  /** Marks a variant as just used, so the size limit removes it last. */
  touch(id: string, variant: string) {
    const entry = this.entries.get(`${id}:${variant}`);
    if (!entry || Date.now() - entry.usedAt < 60_000) return;
    entry.usedAt = Date.now();
    // Also on disk, so it survives a restart.
    fsp.utimes(path.join(entry.dir, 'done'), new Date(), new Date()).catch(() => {});
  }

  /** Deletes the variants used longest ago until the cache is under its limit. */
  trim(): Promise<void> {
    this.trimming ??= (async () => {
      const oldestFirst = [...this.entries.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt);
      for (const [key, entry] of oldestFirst) {
        if (this.totalBytes <= this.deps.maxBytes) break;
        await fsp.rm(entry.dir, { recursive: true, force: true }).catch(() => {});
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
      }
    })().finally(() => {
      this.trimming = null;
    });
    return this.trimming;
  }

  /**
   * Starts (or joins) the encode of one variant and resolves once it can
   * start playing. Returns the path of its playlist.
   *
   * background: low priority, outside the foreground places. Used for songs
   * coming up and for the step up in quality; never for a song being waited on.
   * deadlineMs: an encode still running this long after it became startable
   * is taken for stuck and killed, so it cannot hold a place forever.
   */
  async ensure(
    id: string,
    variant: string,
    options: { background?: boolean; deadlineMs?: number } = {},
  ): Promise<string> {
    const dir = this.dirOf(id, variant);
    const index = path.join(dir, 'index.m3u8');
    if (this.isDone(id, variant)) return index;
    const key = `${id}:${variant}`;
    let run = this.starting.get(key);
    if (!run) {
      run = this.start(id, variant, dir, index, key, options);
      this.starting.set(key, run);
      // Whether it worked or not, the entry goes: a later request joins the
      // running encode through `finishing`, or retries a failed one.
      const mine = run;
      run.catch(() => {}).finally(() => {
        if (this.starting.get(key) === mine) this.starting.delete(key);
      });
    }
    await run;
    return index;
  }

  private async start(
    id: string, variant: string, dir: string, index: string, key: string,
    options: { background?: boolean; deadlineMs?: number },
  ): Promise<void> {
    // Already encoding and past its first segment: nothing to wait for.
    if (this.finishing.has(key)) return;
    const parsed = parseVariant(variant);
    if (!parsed) throw new Error(`Unknown variant ${variant}`);
    const file = await this.deps.fileOf(id);
    if (!file) throw new Error('The file is gone');

    const slot = await this.deps.pool.acquire(options.background ? 'live' : 'foreground');
    let process;
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.mkdir(dir, { recursive: true });
      const hls = [
        '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'event',
        '-hls_flags', 'temp_file+independent_segments',
      ];
      const args = isLossless(parsed.profile)
        // The samples as they are: no channel or bit-depth change, no gain.
        ? ['-i', file, '-map', '0:a:0', '-vn', '-c:a', 'alac', ...hls, '-hls_segment_type', 'fmp4',
           '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', path.join(dir, 's%04d.m4s'), index]
        : ['-i', file, '-map', '0:a:0', '-vn', ...(parsed.gain ? ['-af', `volume=${parsed.gain}dB`] : []),
           '-c:a', 'aac', '-b:a', PROFILES[parsed.profile]!.bitrate, '-ac', '2', ...hls,
           '-hls_segment_filename', path.join(dir, 's%04d.ts'), index];
      process = ffmpeg(args, { nice: options.background });
    } catch (err) {
      slot.release();
      throw err;
    }

    let over = false;
    let failed: Error | null = null;
    let deadline: NodeJS.Timeout | null = null;
    const whole = finished(process)
      .then(async () => {
        await fsp.writeFile(path.join(dir, 'done'), '1');
        this.remember(key, dir, await folderBytes(dir), Date.now());
        if (this.totalBytes > this.deps.maxBytes) void this.trim();
      })
      .catch((err: Error) => {
        failed = err;
        this.deps.log(`transcode ${key}: ${err.message}`);
      })
      .finally(() => {
        over = true;
        if (deadline) clearTimeout(deadline);
        slot.release();
        if (this.finishing.get(key) === whole) this.finishing.delete(key);
      });
    this.finishing.set(key, whole);

    const began = Date.now();
    while (Date.now() - began < START_TIMEOUT_MS) {
      if (over) {
        if (failed) throw new Error('The transcode failed');
        return;
      }
      const playlist = await fsp.readFile(index, 'utf8').catch(() => '');
      if (countSegments(playlist) >= RUNWAY) {
        // Startable: the foreground place goes back now. The encode runs on,
        // and is killed if it overstays.
        slot.startable();
        const limit = options.deadlineMs ?? 10 * 60_000;
        deadline = setTimeout(() => {
          if (over) return;
          this.deps.log(`transcode ${key}: still encoding after ${Math.round(limit / 1000)} s, killed`);
          process.kill('SIGKILL');
        }, limit);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    // Nothing after 30 s (a stuck read from a network share, usually).
    process.kill('SIGKILL');
    throw new Error('The transcode did not start');
  }

  /**
   * The path of one segment, waiting for it if ffmpeg has not written it
   * yet (the playlist lists every segment from the start). Null when nothing
   * will ever write it.
   */
  async segment(id: string, variant: string, name: string): Promise<string | null> {
    const file = path.join(this.dirOf(id, variant), name);
    for (let waited = 0; waited < SEGMENT_WAIT_MS && !fs.existsSync(file); waited += 50) {
      if (this.isDone(id, variant) || !this.isRunning(id, variant)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!fs.existsSync(file)) return null;
    this.touch(id, variant);
    return file;
  }

  /**
   * A finished AAC variant as one .m4a file: the segments joined without
   * re-encoding (about 0.1 s). What a phone downloads whole, to play through
   * dead zones. The same audio frames, so a position in one is the same
   * position in the other.
   */
  async whole(id: string, variant: string): Promise<string> {
    const dir = this.dirOf(id, variant);
    const out = path.join(dir, 'whole.m4a');
    if (fs.existsSync(out)) return out;
    let join = this.joining.get(dir);
    if (!join) {
      join = (async () => {
        const playlist = await fsp.readFile(path.join(dir, 'index.m3u8'), 'utf8');
        const segments = playlist.match(/^s\d+\.ts$/gm) ?? [];
        if (!segments.length) throw new Error('No segments to join');
        const tmp = path.join(dir, 'whole.tmp.m4a');
        await finished(ffmpeg(
          ['-y', '-i', `concat:${segments.join('|')}`, '-map', '0:a:0', '-c', 'copy',
           '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-f', 'mp4', tmp],
          { cwd: dir },
        ));
        await fsp.rename(tmp, out);
        const key = `${id}:${variant}`;
        this.remember(key, dir, await folderBytes(dir), Date.now());
        return out;
      })().finally(() => this.joining.delete(dir));
      this.joining.set(dir, join);
    }
    return join;
  }

  /**
   * Prepares variants ahead of time, two at a time at low priority. A song
   * someone presses play on never waits for this queue: it joins an encode
   * already running, or starts its own.
   */
  warm(items: { id: string; variant: string }[]) {
    for (const item of items) {
      if (this.isDone(item.id, item.variant) || this.isRunning(item.id, item.variant)) continue;
      if (this.warmQueue.some((w) => w.id === item.id && w.variant === item.variant)) continue;
      // Bounded: a client that asks for its whole library gets the newest asks.
      if (this.warmQueue.length >= WARM_QUEUE_MAX) this.warmQueue.shift();
      this.warmQueue.push(item);
    }
    this.pumpWarm();
  }

  get warmLoad() {
    return { queued: this.warmQueue.length, active: this.warming };
  }

  private pumpWarm() {
    while (this.warming < WARM_AT_ONCE && this.warmQueue.length) {
      const { id, variant } = this.warmQueue.shift()!;
      if (this.isDone(id, variant)) continue;
      this.warming++;
      // The place is held until ffmpeg exits, not just until the song is startable.
      this.ensure(id, variant, { background: true })
        .then(() => this.whenFinished(id, variant))
        .catch((err) => {
          if (!(err instanceof Busy)) this.deps.log(`warm ${id}:${variant}: ${(err as Error).message}`);
        })
        .finally(() => {
          this.warming--;
          this.pumpWarm();
        });
    }
  }

  /** Waits for every encode in progress. For shutdown and tests. */
  async idle() {
    while (this.starting.size || this.finishing.size || this.warming || this.warmQueue.length) {
      await Promise.allSettled([...this.starting.values(), ...this.finishing.values()]);
      await new Promise((r) => setTimeout(r, 10));
    }
    await this.trimming;
  }
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    total += await fsp.stat(path.join(dir, name)).then((s) => s.size, () => 0);
  }
  return total;
}
