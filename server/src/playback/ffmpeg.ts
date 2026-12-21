// Running ffmpeg, with a limit on how many run at once.
//
// Two limits:
//   - "foreground": someone pressed play and is waiting. Few at a time, and
//     the place is given back as soon as the song can start.
//   - "live": every ffmpeg alive, whatever it is for. A burst of requests
//     must not start one ffmpeg each.
// A caller that cannot get a place in time gets Busy (a 503 the player
// retries) instead of waiting behind a stuck encode forever.
import { spawn, type ChildProcess } from 'node:child_process';

export class Busy extends Error {
  constructor() {
    super('The transcoder is busy');
  }
}

export interface Slot {
  /** The song can start: give the foreground place back, keep the live one. */
  startable(): void;
  /** ffmpeg has exited: give everything back. */
  release(): void;
}

export class FfmpegPool {
  private readonly foregroundMax: number;
  private foreground = 0;
  private live = 0;
  private waiters: (() => void)[] = [];

  constructor(foregroundMax: number) {
    this.foregroundMax = Math.max(1, foregroundMax);
  }

  private get liveMax() {
    return Math.max(this.foregroundMax * 2, 6);
  }

  get load() {
    return { foreground: this.foreground, live: this.live, waiting: this.waiters.length };
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  async acquire(kind: 'foreground' | 'live', timeoutMs = 20_000): Promise<Slot> {
    const full = () => this.live >= this.liveMax || (kind === 'foreground' && this.foreground >= this.foregroundMax);
    const started = Date.now();
    while (full()) {
      const left = timeoutMs - (Date.now() - started);
      if (left <= 0) throw new Busy();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          resolve();
        }, left);
        const waiter = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiters.push(waiter);
      });
    }
    this.live++;
    let holdsForeground = kind === 'foreground';
    if (holdsForeground) this.foreground++;
    let released = false;
    const startable = () => {
      if (!holdsForeground) return;
      holdsForeground = false;
      this.foreground--;
      this.wake();
    };
    return {
      startable,
      release: () => {
        if (released) return;
        released = true;
        startable();
        this.live--;
        this.wake();
      },
    };
  }
}

/**
 * Starts ffmpeg. `nice` runs it at low priority: background work must never
 * slow down a song someone is waiting for.
 */
export function ffmpeg(args: string[], options: { nice?: boolean; output?: 'pipe' | 'ignore'; cwd?: string } = {}): ChildProcess {
  // Quiet unless the caller chose a log level itself.
  const all = [...(args[0] === '-v' ? [] : ['-v', 'error']), '-nostdin', ...args];
  const stdio: ['ignore', 'pipe' | 'ignore', 'pipe'] = ['ignore', options.output ?? 'ignore', 'pipe'];
  return options.nice
    ? spawn('nice', ['-n', '10', 'ffmpeg', ...all], { stdio, cwd: options.cwd })
    : spawn('ffmpeg', all, { stdio, cwd: options.cwd });
}

/** Resolves when ffmpeg exits cleanly; rejects with what it printed otherwise. */
export function finished(process: ChildProcess): Promise<void> {
  let stderr = '';
  process.stderr?.on('data', (d) => {
    if (stderr.length < 2000) stderr += d;
  });
  return new Promise((resolve, reject) => {
    process.on('error', reject);
    process.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().slice(0, 300)}`)),
    );
  });
}
