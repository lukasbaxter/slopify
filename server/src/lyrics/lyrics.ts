// A song's lyrics. Looked for, in order: a .lrc file beside the song, the
// lyrics in the file's own tags, then the lyrics providers (plugins that are
// switched on).
// What a provider finds is kept, and saved as a .lrc beside the song when
// the library is writable, so it is there for any other player too.
//
// A provider may also have the lyrics timed below the line (every word,
// every character): that is kept in the database only, and asked for once
// for every song that has lyrics.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { isSynced, parseLrc, toLrc, type LyricLine } from './lrc.ts';
import { pack, sameWords, unpack, type Timing } from './timing.ts';

export type Kind = 'synced' | 'plain' | 'instrumental';
export interface Found {
  kind: Kind; lines: LyricLine[];
  /** Null: the provider times below the line but has not for this song. Left out: it never does. */
  timing?: Timing | null;
}
export interface Wanted {
  title: string; artist: string; album: string; durationMs: number;
  /** The MusicBrainz recording id from the song's file. */
  recording: string | null;
  /** The song has its lyrics: only timing below the line is asked for. */
  timed?: boolean;
}
export interface LyricsProvider {
  name: string;
  /** Null: this song has none here. Throws when it could not ask. */
  find(track: Wanted): Promise<Found | null>;
}
export interface LyricsDoc { kind: Kind; lines: LyricLine[]; source: string; timing?: Timing }

const DAY = 86_400_000;
const FS_TIMEOUT_MS = 2000;

/** A disk that has stopped answering must not hold a request. */
const soon = <T>(work: Promise<T>): Promise<T | null> =>
  Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), FS_TIMEOUT_MS).unref())]);

/** How long a reply waits for the timing below the line before going without it. */
const TIMING_WAIT_MS = 2500;

export class Lyrics {
  private readonly db: Db;
  private readonly musicDir: string;
  /** Asked each time: plugins come and go while the server runs. */
  private readonly providersNow: () => LyricsProvider[];
  private get providers() {
    return this.providersNow();
  }
  private readonly saveToLibrary: boolean;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly looking = new Map<string, Promise<LyricsDoc | null>>();

  constructor(deps: {
    db: Db; musicDir: string; providers: () => LyricsProvider[]; saveToLibrary: boolean; now: () => number; log: (message: string) => void;
  }) {
    this.db = deps.db;
    this.musicDir = deps.musicDir;
    this.providersNow = deps.providers;
    this.saveToLibrary = deps.saveToLibrary;
    this.now = deps.now;
    this.log = deps.log;
  }

  private track(id: string) {
    const row = this.db.get<{ path: string; title: string; duration_ms: number; mbid: string | null; album: string; artist: string | null }>(
      `SELECT t.path, t.title, t.duration_ms, t.mbid, al.title AS album,
              (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
               WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist
       FROM tracks t JOIN albums al ON al.id = t.album_id WHERE t.id = ? AND t.missing_since IS NULL`, id);
    if (!row) throw notFound('track');
    return row;
  }

  private stored(id: string): (LyricsDoc & { fileMtime: number | null }) | null {
    const row = this.db.get<{ kind: Kind; source: string; lines: string; file_mtime: number | null }>(
      'SELECT kind, source, lines, file_mtime FROM lyrics WHERE track_id = ?', id);
    return row ? { kind: row.kind, source: row.source, lines: JSON.parse(row.lines), fileMtime: row.file_mtime } : null;
  }

  private store(id: string, found: Found, source: string, fileMtime: number | null = null): LyricsDoc {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO lyrics (track_id, kind, source, lines, file_mtime, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (track_id) DO UPDATE SET kind = excluded.kind, source = excluded.source, lines = excluded.lines,
           file_mtime = excluded.file_mtime, updated_at = excluded.updated_at`,
        id, found.kind, source, JSON.stringify(found.lines), fileMtime, this.now(),
      );
      this.db.run('DELETE FROM lyrics_lookups WHERE track_id = ?', id);
    });
    return { kind: found.kind, lines: found.lines, source };
  }

  private storedTiming(id: string): Timing | null {
    const row = this.db.get<{ verified: number; source: string; lines: Uint8Array; bars: string | null }>('SELECT verified, source, lines, bars FROM lyrics_timing WHERE track_id = ?', id);
    return row ? { verified: !!row.verified, source: row.source, lines: unpack(row.lines), ...(row.bars && { bars: JSON.parse(row.bars) as number[] }) } : null;
  }

  /** Keeps what a provider said about timing below the line: the timing, or (null) that it has none yet. */
  private settleTiming(id: string, timing: Timing | null, answered = true) {
    const now = this.now();
    if (timing) {
      this.db.transaction(() => {
        this.db.run(
          `INSERT INTO lyrics_timing (track_id, verified, source, lines, bars, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (track_id) DO UPDATE SET verified = excluded.verified, source = excluded.source, lines = excluded.lines, bars = excluded.bars, updated_at = excluded.updated_at`,
          id, timing.verified ? 1 : 0, timing.source, pack(timing.lines), timing.bars ? JSON.stringify(timing.bars) : null, now,
        );
        this.db.run('DELETE FROM lyrics_timing_lookups WHERE track_id = ?', id);
      });
      return;
    }
    // Sources get to a song in their own time: again daily for two weeks, weekly for two months, then monthly.
    // Nobody could be asked: soon again, and it does not count as a try.
    const before = this.db.get<{ tries: number; first_at: number }>('SELECT tries, first_at FROM lyrics_timing_lookups WHERE track_id = ?', id);
    const since = now - (before?.first_at ?? now);
    const wait = !answered ? DAY / 24 : since < 14 * DAY ? DAY : since < 60 * DAY ? 7 * DAY : 30 * DAY;
    this.db.run(
      `INSERT INTO lyrics_timing_lookups (track_id, tries, first_at, next_try_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (track_id) DO UPDATE SET tries = excluded.tries, next_try_at = excluded.next_try_at`,
      id, (before?.tries ?? 0) + (answered ? 1 : 0), before?.first_at ?? now, now + wait,
    );
  }

  /** The lyrics with their timing below the line, when there is one and it is of these words. */
  private withTiming(id: string, doc: LyricsDoc): LyricsDoc {
    if (doc.kind === 'instrumental') return doc;
    const timing = this.storedTiming(id);
    if (!timing) return doc;
    if (sameWords(doc.lines, timing)) return { ...doc, timing };
    // Other words than the song's own lyrics here. Timing that was checked against the
    // recording itself is of what is really sung: a .lrc of another version of the song
    // (or a badly timed one) gives way to it. The file itself is left as it is.
    // Unchecked timing never replaces the lyrics a song has.
    if (!timing.verified) return doc;
    // A file written or edited after the timing was made is someone's deliberate choice: it stays.
    const kept = this.db.get<{ file_mtime: number | null; made: number }>(
      'SELECT l.file_mtime, g.updated_at AS made FROM lyrics_timing g LEFT JOIN lyrics l ON l.track_id = g.track_id WHERE g.track_id = ?', id);
    if (doc.source === 'file' && kept?.file_mtime != null && kept.file_mtime > kept.made) return doc;
    return { kind: 'synced', source: timing.source, lines: timing.lines.map((l) => ({ startMs: l.startMs, text: l.text })), timing };
  }

  private sidecar(trackPath: string) {
    return path.join(this.musicDir, trackPath.replace(/\.[^./]+$/, '.lrc'));
  }

  /** The .lrc beside the song, when there is one and it is newer than what is stored. */
  private async fromFile(id: string, trackPath: string, known: number | null): Promise<LyricsDoc | 'same' | null> {
    const file = this.sidecar(trackPath);
    const stat = await soon(fsp.stat(file));
    if (!stat || !stat.size) return null;
    const mtime = Math.floor(stat.mtimeMs);
    if (known === mtime) return 'same';
    const text = await soon(fsp.readFile(file, 'utf8'));
    if (!text) return null;
    const lines = parseLrc(text).filter((l) => l.text || l.startMs !== null);
    if (!lines.some((l) => l.text)) return null;
    return this.store(id, { kind: isSynced(lines) ? 'synced' : 'plain', lines }, 'file', mtime);
  }

  /** Lyrics written into the file's tags. */
  private async fromTags(id: string, trackPath: string): Promise<LyricsDoc | null> {
    const meta = await soon(parseFile(path.join(this.musicDir, trackPath), { skipCovers: true, duration: false }));
    for (const tag of meta?.common.lyrics ?? []) {
      const lines = tag.syncText?.length
        ? tag.syncText.map((s) => ({ startMs: s.timestamp ?? null, text: s.text.trim() }))
        : parseLrc(tag.text ?? '');
      const kept = lines.filter((l) => l.text || l.startMs !== null);
      if (kept.some((l) => l.text)) return this.store(id, { kind: isSynced(kept) ? 'synced' : 'plain', lines: kept }, 'tag');
    }
    return null;
  }

  /**
   * What is known without asking another server: what is stored, the .lrc
   * beside the song (which wins, also when it was edited since), the tags.
   */
  private async local(id: string, trackPath: string): Promise<LyricsDoc | null> {
    const have = this.stored(id);
    const file = await this.fromFile(id, trackPath, have?.source === 'file' ? have.fileMtime : null);
    if (file && file !== 'same') return file;
    if (have) return have;
    // The tags are read once: a song that was looked up before has been through this.
    if (this.db.get('SELECT 1 FROM lyrics_lookups WHERE track_id = ?', id)) return null;
    return this.fromTags(id, trackPath);
  }

  private wanted(t: ReturnType<Lyrics['track']>): Wanted {
    return { title: t.title, artist: t.artist ?? '', album: t.album, durationMs: t.duration_ms, recording: t.mbid };
  }

  /** Whether the providers should be asked (again) for this song now. */
  private due(id: string): boolean {
    const row = this.db.get<{ next_try_at: number }>('SELECT next_try_at FROM lyrics_lookups WHERE track_id = ?', id);
    return !row || row.next_try_at <= this.now();
  }

  /** Asks the providers in order. Remembers a miss: again daily for a week, then weekly. */
  private async fromProviders(id: string, t: ReturnType<Lyrics['track']>): Promise<LyricsDoc | null> {
    const wanted = this.wanted(t);
    const providers = this.providers;
    this.justAsked.add(id);
    let answered = providers.length === 0;
    for (const provider of providers) {
      try {
        const found = await provider.find(wanted);
        answered = true;
        if (!found) continue;
        const doc = this.store(id, found, provider.name);
        if (found.timing !== undefined && found.kind !== 'instrumental') this.settleTiming(id, found.timing);
        if (this.saveToLibrary && found.kind !== 'instrumental') await this.saveBeside(t.path, found.lines);
        return doc;
      } catch (err) {
        this.log(`lyrics ${provider.name}: ${(err as Error).message}`);
      }
    }
    const now = this.now();
    const before = this.db.get<{ tries: number; first_at: number }>('SELECT tries, first_at FROM lyrics_lookups WHERE track_id = ?', id);
    // Nobody could be asked (the internet is down): soon again, and it does not count as a try.
    const wait = !answered ? DAY / 24 : now - (before?.first_at ?? now) < 7 * DAY ? DAY : 7 * DAY;
    this.db.run(
      `INSERT INTO lyrics_lookups (track_id, tries, first_at, next_try_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (track_id) DO UPDATE SET tries = excluded.tries, next_try_at = excluded.next_try_at`,
      id, (before?.tries ?? 0) + (answered ? 1 : 0), before?.first_at ?? now, now + wait,
    );
    return null;
  }

  /**
   * Asks the providers for the timing below the line of a song that has its
   * lyrics. Nothing but the timing is taken from the answer, and nothing is
   * written beside the song. True when there was one.
   */
  async askTiming(id: string): Promise<boolean> {
    const wanted = { ...this.wanted(this.track(id)), timed: true };
    const providers = this.providers;
    // Nobody to ask is not a miss: the song is looked at again soon.
    let answered = false;
    for (const provider of providers) {
      try {
        const found = await provider.find(wanted);
        answered = true;
        if (!found?.timing) continue;
        this.settleTiming(id, found.timing);
        return true;
      } catch (err) {
        this.log(`lyrics ${provider.name}: ${(err as Error).message}`);
      }
    }
    this.settleTiming(id, null, answered);
    return false;
  }

  /** Writes the .lrc beside the song, never over one that is there. A read-only library is not an error. */
  private async saveBeside(trackPath: string, lines: LyricLine[]) {
    try {
      await fsp.writeFile(this.sidecar(trackPath), toLrc(lines), { flag: 'wx' });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EROFS' && code !== 'EACCES' && code !== 'EPERM') this.log(`lyrics: could not save beside ${trackPath}: ${(err as Error).message}`);
    }
  }

  private async lines(id: string, t: ReturnType<Lyrics['track']>, options: { fresh?: boolean; localOnly?: boolean }): Promise<LyricsDoc | null> {
    const local = await this.local(id, t.path);
    if (local && !(options.fresh && local.source !== 'file')) return local;
    if (options.localOnly || !(options.fresh || this.due(id))) return local;
    return (await this.fromProviders(id, t)) ?? local;
  }

  /**
   * A song's lyrics, or null when it has none (yet). `fresh` asks the
   * providers again even if they were asked recently. `timing`: someone is
   * looking at the lyrics, so timing below the line is asked for now if it is due.
   */
  get(id: string, options: { fresh?: boolean; localOnly?: boolean; timing?: boolean } = {}): Promise<LyricsDoc | null> {
    const key = `${id}:${options.fresh ? 'f' : ''}${options.localOnly ? 'l' : ''}${options.timing ? 't' : ''}`;
    let running = this.looking.get(key);
    if (!running) {
      running = (async () => {
        const t = this.track(id);
        const doc = await this.lines(id, t, options);
        // The sources were asked just now, for the lyrics: what they had of timing came with it.
        const asked = this.justAsked.delete(id);
        if (!doc) return null;
        // "Look again now" is also for the timing below the line, if the song has none.
        if (options.fresh && doc.kind !== 'instrumental' && !this.db.get('SELECT 1 FROM lyrics_timing WHERE track_id = ?', id)) await this.askTiming(id);
        // Someone is looking at this song's lyrics now: its timing is asked for now, not when the
        // task gets to it. A quick answer is in this reply; a slow one is there the next time.
        else if (options.timing && !asked && doc.kind !== 'instrumental' && this.timingDue(id)) {
          const asking = this.askTiming(id).catch(() => false);
          await Promise.race([asking, new Promise((done) => setTimeout(done, TIMING_WAIT_MS).unref())]);
        }
        return this.withTiming(id, doc);
      })().finally(() => this.looking.delete(key));
      this.looking.set(key, running);
    }
    return running;
  }

  private readonly justAsked = new Set<string>();

  /** No timing below the line yet, and the sources were not asked lately. */
  private timingDue(id: string): boolean {
    if (!this.providers.length) return false;
    const has = this.db.get<{ verified: number; bars: string | null; updated_at: number }>('SELECT verified, bars, updated_at FROM lyrics_timing WHERE track_id = ?', id);
    // Timing a source has not checked against the recording may be bettered: asked again after two days.
    // Checked timing is bettered now and then too (a source learns to time a line it could not): monthly.
    // So may timing that came without the song's bars.
    if (has) return has.updated_at + (has.verified && has.bars ? 30 : 2) * DAY <= this.now();
    const row = this.db.get<{ next_try_at: number }>('SELECT next_try_at FROM lyrics_timing_lookups WHERE track_id = ?', id);
    return !row || row.next_try_at <= this.now();
  }

  /** Songs with no lyrics whose next look is due, for the background task. */
  pending(limit: number): string[] {
    return this.db
      .all<{ id: string }>(
        `SELECT t.id FROM tracks t LEFT JOIN lyrics l ON l.track_id = t.id LEFT JOIN lyrics_lookups k ON k.track_id = t.id
         WHERE t.missing_since IS NULL AND l.track_id IS NULL AND (k.track_id IS NULL OR k.next_try_at <= ?)
         ORDER BY k.track_id IS NOT NULL, t.added_at DESC LIMIT ?`,
        this.now(), limit,
      )
      .map((r) => r.id);
  }

  /** Songs with lyrics but no timing below the line, whose next ask is due, for the background task. */
  pendingTiming(limit: number): string[] {
    return this.db
      .all<{ id: string }>(
        `SELECT t.id FROM lyrics l JOIN tracks t ON t.id = l.track_id
         LEFT JOIN lyrics_timing g ON g.track_id = t.id LEFT JOIN lyrics_timing_lookups k ON k.track_id = t.id
         WHERE t.missing_since IS NULL AND l.kind != 'instrumental' AND g.track_id IS NULL AND (k.track_id IS NULL OR k.next_try_at <= ?)
         ORDER BY k.track_id IS NOT NULL, t.added_at DESC LIMIT ?`,
        this.now(), limit,
      )
      .map((r) => r.id);
  }

  counts() {
    return this.db.get<{ songs: number; withLyrics: number; instrumental: number; timed: number }>(
      `SELECT (SELECT COUNT(*) FROM tracks WHERE missing_since IS NULL) AS songs,
              (SELECT COUNT(*) FROM lyrics_timing) AS timed,
              (SELECT COUNT(*) FROM lyrics WHERE kind != 'instrumental') AS withLyrics,
              (SELECT COUNT(*) FROM lyrics WHERE kind = 'instrumental') AS instrumental`)!;
  }
}
