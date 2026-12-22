// Asks the plugins that pick songs, before the server's own rules do: what
// plays next, songs like a song, songs that fit words, a mix around an
// artist. The rules are always there to fall back on, so nothing here ever
// fails: no plugin, no answer in time, an error or nonsense all come out as
// "no answer" (null). A plugin that did not answer is left alone for a
// while, so that one that is down does not slow every pick.
import type { Db } from '../core/db.ts';
import type { ArtistMixWanted, NextWanted, Provides, RecentListen } from '../plugins/api.ts';
import type { Plugins } from '../plugins/plugins.ts';

type Picking = 'nextSongs' | 'similarSongs' | 'songsForWords' | 'artistMix';
export interface Picked { ids: string[]; by: string }

/** How long each kind of question may take. Words are typed and waited for; the next song is not. */
export const PICK_TIMEOUTS: Record<Picking, number> = { nextSongs: 1500, similarSongs: 3000, songsForWords: 20_000, artistMix: 5000 };
const REST_MS = 30_000;
const RECENT = 30;

export class Pickers {
  private readonly db: Db;
  private readonly plugins: Plugins;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly timeouts: Record<Picking, number>;
  /** Plugins that did not answer, and until when they are not asked again. */
  private readonly resting = new Map<string, number>();

  constructor(deps: { db: Db; plugins: Plugins; now: () => number; log: (message: string) => void; timeouts?: Partial<Record<Picking, number>> }) {
    this.db = deps.db;
    this.plugins = deps.plugins;
    this.now = deps.now;
    this.log = deps.log;
    this.timeouts = { ...PICK_TIMEOUTS, ...deps.timeouts };
  }

  /** Whether a plugin that is switched on answers this at all. */
  can(what: Picking): boolean {
    return this.plugins.providers(what).length > 0;
  }

  /** What the listener did lately, oldest first. */
  private recent(userId: string): RecentListen[] {
    return this.db
      .all<RecentListen>(
        'SELECT track_id AS song, started_at AS at, played_ms AS playedMs, reason FROM play_events WHERE user_id = ? ORDER BY started_at DESC LIMIT ?',
        userId, RECENT,
      )
      .reverse();
  }

  /** Of what a plugin named: the songs that are here to play, that the listener has not hidden, each once. */
  private usable(userId: string, found: unknown, exclude: Set<string>): string[] {
    if (!Array.isArray(found)) return [];
    const ids = [...new Set(found.filter((id): id is string => typeof id === 'string' && id.length <= 64 && !exclude.has(id)))].slice(0, 1000);
    const ok = new Set<string>();
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = this.db.all<{ id: string }>(
        `SELECT t.id FROM tracks t WHERE t.id IN (${part.map(() => '?').join(',')}) AND t.missing_since IS NULL AND t.duplicate_of IS NULL
           AND NOT EXISTS (SELECT 1 FROM track_dislikes d WHERE d.user_id = ? AND d.track_id = t.id)`,
        ...part, userId,
      );
      for (const r of rows) ok.add(r.id);
    }
    return ids.filter((id) => ok.has(id));
  }

  private async ask<C extends Picking>(what: C, userId: string, exclude: Set<string>, wanted: Parameters<NonNullable<Provides[C]>>[0]): Promise<Picked | null> {
    for (const { plugin, ask } of this.plugins.providers(what)) {
      if ((this.resting.get(plugin) ?? 0) > this.now()) continue;
      let timer: NodeJS.Timeout | undefined;
      try {
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('no answer in time')), this.timeouts[what]);
        });
        const found = await Promise.race([(ask as (w: typeof wanted) => Promise<unknown>)(wanted), late]);
        const ids = this.usable(userId, found, exclude);
        if (ids.length) return { ids, by: plugin };
      } catch (err) {
        this.resting.set(plugin, this.now() + REST_MS);
        this.log(`${plugin}: ${what}: ${(err as Error).message}; the server's own picks instead`);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  private base(userId: string, count: number, exclude: Set<string>) {
    // A plugin need not be sent thousands of ids: the newest of the queue are what it could pick again.
    return { listener: userId, count, exclude: [...exclude].slice(-2000) };
  }

  next(userId: string, mode: NextWanted['mode'], seeds: string[], count: number, exclude: Set<string>, device: string): Promise<Picked | null> {
    if (!this.can('nextSongs')) return Promise.resolve(null);
    return this.ask('nextSongs', userId, exclude, { ...this.base(userId, count, exclude), mode, seeds, recent: this.recent(userId), device, now: this.now() });
  }

  similar(userId: string, songs: string[], count: number, exclude: Set<string>): Promise<Picked | null> {
    if (!this.can('similarSongs')) return Promise.resolve(null);
    return this.ask('similarSongs', userId, exclude, { ...this.base(userId, count, exclude), songs });
  }

  forWords(userId: string, words: string, count: number): Promise<Picked | null> {
    if (!this.can('songsForWords')) return Promise.resolve(null);
    return this.ask('songsForWords', userId, new Set(), { ...this.base(userId, count, new Set()), words, recent: this.recent(userId), now: this.now() });
  }

  artistMix(userId: string, mix: Pick<ArtistMixWanted, 'artist' | 'songs' | 'near' | 'day'>, count: number, exclude: Set<string>): Promise<Picked | null> {
    if (!this.can('artistMix')) return Promise.resolve(null);
    return this.ask('artistMix', userId, exclude, { ...this.base(userId, count, exclude), ...mix });
  }
}
