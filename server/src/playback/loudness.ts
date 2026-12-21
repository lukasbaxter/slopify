// Volume normalisation. Every song is measured once (EBU R128 integrated
// loudness and true peak, one ffmpeg pass) and played at a common loudness
// of -14 LUFS. Loud masters are turned down; quiet ones are turned up only
// as far as their peaks allow (the true peak stays at or under -1 dBTP), so
// nothing clips and no limiter touches the music.
//
// An album played as an album keeps its own balance: one gain for all its
// tracks, from the whole album's loudness, so a quiet interlude stays quiet.
// Anything else (a playlist, a shuffle, a mix) is levelled track by track.
//
// Who applies the gain: apps that can scale audio themselves do, from the
// `gain` every track carries. iPhones playing HLS cannot, so their AAC
// streams are encoded with the gain in ("?norm=track" on the master
// playlist), each gain value being its own cached variant.
import type { Db } from '../core/db.ts';
import { ffmpeg, type FfmpegPool } from './ffmpeg.ts';
import type { Sources } from './sources.ts';

export const TARGET_LUFS = -14;
const PEAK_CEILING = -1;
const MAX_CUT = -20;
const MAX_BOOST = 12;
/** Below this a "song" is silence or a sound effect: left alone. */
const SILENT = -60;
const RETRY_FAILED_MS = 7 * 86_400_000;

export interface Measured { loudness: number | null; peak: number | null }
export type GainMode = 'track' | 'album';

/**
 * The gain in dB that brings a song to the target, or null when it has not
 * been measured. A cut is never limited; a boost stops where the true peak
 * would pass the ceiling. One decimal, which is also the cache key.
 */
export function gainDb(m: Measured | null | undefined): number | null {
  if (!m || m.loudness === null || !Number.isFinite(m.loudness)) return null;
  if (m.loudness < SILENT) return 0;
  let gain = TARGET_LUFS - m.loudness;
  if (gain > 0 && m.peak !== null && Number.isFinite(m.peak)) gain = Math.max(0, Math.min(gain, PEAK_CEILING - m.peak));
  gain = Math.max(MAX_CUT, Math.min(MAX_BOOST, gain));
  return Math.round(gain * 10) / 10 || 0; // never -0
}

/** The same sum inside SQLite, for the gain every track document carries. */
export const gainSql = (loudness: string, peak: string) => `
  CASE WHEN ${loudness} IS NULL THEN NULL
       WHEN ${loudness} < ${SILENT} THEN 0
       ELSE ROUND(MAX(${MAX_CUT}, MIN(${MAX_BOOST},
         CASE WHEN ${TARGET_LUFS} - ${loudness} > 0 AND ${peak} IS NOT NULL
              THEN MAX(0, MIN(${TARGET_LUFS} - ${loudness}, ${PEAK_CEILING} - ${peak}))
              ELSE ${TARGET_LUFS} - ${loudness} END)), 1) + 0.0
  END`;

/**
 * An album's loudness from its tracks': the average energy weighted by
 * length (near enough what measuring it as one long file gives) and the
 * highest peak of any of them.
 */
export function albumLoudness(tracks: { loudness: number | null; peak: number | null; durationMs: number }[]): Measured {
  let energy = 0;
  let ms = 0;
  let peak: number | null = null;
  for (const t of tracks) {
    if (t.loudness === null || !Number.isFinite(t.loudness) || t.loudness < SILENT) continue;
    const length = Math.max(1, t.durationMs);
    energy += length * 10 ** (t.loudness / 10);
    ms += length;
    if (t.peak !== null && Number.isFinite(t.peak)) peak = peak === null ? t.peak : Math.max(peak, t.peak);
  }
  if (!ms) return { loudness: null, peak: null };
  return { loudness: Math.round(10 * Math.log10(energy / ms) * 100) / 100, peak };
}

/**
 * Reads the summary ffmpeg's ebur128 filter prints when it ends:
 *   Integrated loudness:
 *     I:         -11.3 LUFS
 *   True peak:
 *     Peak:        0.4 dBFS
 */
export function parseEbur128(stderr: string): Measured | null {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const loudness = /^\s*I:\s*(-?[\d.]+|-inf)\s*LUFS/m.exec(summary);
  if (!loudness) return null;
  const peak = /^\s*Peak:\s*(-?[\d.]+|-inf)\s*dBFS/m.exec(summary);
  const number = (s: string | undefined) => (s === undefined ? null : s === '-inf' ? -70 : Number(s));
  return { loudness: number(loudness[1]), peak: number(peak?.[1]) };
}

export class Loudness {
  private readonly db: Db;
  private readonly sources: Sources;
  private readonly pool: FfmpegPool;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  /** Measurements in progress, so two requests for one song share one. */
  private readonly inFlight = new Map<string, Promise<boolean>>();

  constructor(deps: { db: Db; sources: Sources; pool: FfmpegPool; now: () => number; log: (message: string) => void }) {
    this.db = deps.db;
    this.sources = deps.sources;
    this.pool = deps.pool;
    this.now = deps.now;
    this.log = deps.log;
  }

  /** Both gains of a track; null when there is no such track. */
  gains(id: string): { track: number | null; album: number | null } | null {
    const row = this.db.get<{ l: number | null; p: number | null; al: number | null; ap: number | null }>(
      `SELECT t.loudness AS l, t.true_peak AS p, a.loudness AS al, a.true_peak AS ap
       FROM tracks t JOIN albums a ON a.id = t.album_id WHERE t.id = ?`, id);
    if (!row) return null;
    return { track: gainDb({ loudness: row.l, peak: row.p }), album: gainDb({ loudness: row.al, peak: row.ap }) };
  }

  /** The gain to play a track at: the album's when asked for and known, else its own. Null: not measured yet. */
  gainFor(id: string, mode: GainMode): number | null {
    const g = this.gains(id);
    if (!g) return null;
    return mode === 'album' ? (g.album ?? g.track) : g.track;
  }

  isMeasured(id: string): boolean {
    return !!this.db.get('SELECT 1 FROM tracks WHERE id = ? AND loudness_at IS NOT NULL', id);
  }

  /** Songs still to measure: those people play, like or keep in playlists first; failures again after a week. */
  pending(): string[] {
    return this.db
      .all<{ id: string }>(
        `SELECT t.id FROM tracks t
         WHERE t.missing_since IS NULL AND (t.loudness_at IS NULL OR (t.loudness IS NULL AND t.loudness_at < ?))
         ORDER BY (t.id IN (SELECT track_id FROM plays) OR t.id IN (SELECT track_id FROM track_likes)
                   OR t.id IN (SELECT track_id FROM playlist_items)) DESC, t.album_id`,
        this.now() - RETRY_FAILED_MS,
      )
      .map((r) => r.id);
  }

  /** Measures one song and stores the result. False when it could not be measured now. */
  measure(id: string): Promise<boolean> {
    let running = this.inFlight.get(id);
    if (!running) {
      running = this.run(id)
        .catch((err: Error) => {
          this.log(`loudness ${id}: ${err.message}`);
          return false;
        })
        .finally(() => this.inFlight.delete(id));
      this.inFlight.set(id, running);
    }
    return running;
  }

  /** Measures in the background, for a song that is about to play. */
  measureSoon(id: string, then?: () => void) {
    if (this.inFlight.size >= 8 && !this.inFlight.has(id)) return; // the task will get to it
    void this.measure(id).then((ok) => ok && then?.());
  }

  private async run(id: string): Promise<boolean> {
    const source = await this.sources.find(id);
    if (!source) return false;
    // Waits for a place like any other ffmpeg; busy means try again later, not "failed".
    const slot = await this.pool.acquire('live', 60_000);
    let result: Measured | null;
    try {
      result = await new Promise<Measured | null>((resolve, reject) => {
        // "-v info" so the summary is printed; the per-frame lines only come at verbose.
        const process = ffmpeg(
          ['-v', 'info', '-hide_banner', '-i', source.path, '-map', '0:a:0', '-vn', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'],
          { nice: true },
        );
        let stderr = '';
        process.stderr?.on('data', (d) => {
          stderr += d;
          if (stderr.length > 64 * 1024) stderr = stderr.slice(-16 * 1024);
        });
        const timer = setTimeout(() => process.kill('SIGKILL'), Math.max(120_000, source.durationMs / 5));
        process.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        process.on('close', () => {
          clearTimeout(timer);
          resolve(parseEbur128(stderr));
        });
      });
    } finally {
      slot.release();
    }
    this.db.transaction(() => {
      this.db.run('UPDATE tracks SET loudness = ?, true_peak = ?, loudness_at = ? WHERE id = ?',
        result?.loudness ?? null, result?.peak ?? null, this.now(), id);
      const album = this.db.get<{ album_id: string }>('SELECT album_id FROM tracks WHERE id = ?', id);
      if (album) this.refreshAlbum(album.album_id);
    });
    if (!result) this.log(`loudness ${id}: ffmpeg gave no measurement`);
    return result !== null;
  }

  private refreshAlbum(albumId: string) {
    const tracks = this.db.all<{ loudness: number | null; peak: number | null; durationMs: number }>(
      'SELECT loudness, true_peak AS peak, duration_ms AS durationMs FROM tracks WHERE album_id = ? AND missing_since IS NULL', albumId);
    const album = albumLoudness(tracks);
    this.db.run('UPDATE albums SET loudness = ?, true_peak = ? WHERE id = ?', album.loudness, album.peak, albumId);
  }
}
