// Where a song's file is right now.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../core/db.ts';

export interface Source {
  path: string;
  size: number;
  /** Lower-case extension with the dot, e.g. ".flac". */
  ext: string;
  title: string;
  artist: string;
  durationMs: number;
  sampleRate: number;
}

const STAT_TIMEOUT_MS = 1500;

export class Sources {
  private readonly db: Db;
  private readonly musicDir: string;
  private readonly rescan: (folder: string) => void;
  private readonly log: (message: string) => void;
  /** Stats that have not answered. While one is stuck, no more are started. */
  private stuck = 0;
  private readonly rescanned = new Map<string, number>();

  constructor(db: Db, musicDir: string, rescan: (folder: string) => void, log: (message: string) => void) {
    this.db = db;
    this.musicDir = musicDir;
    this.rescan = rescan;
    this.log = log;
  }

  /**
   * A stat that gives up. A network share that has stopped answering must
   * not hold a request: past the time limit the database's record is
   * trusted. "missing" means the disk answered and the file is not there.
   */
  private stat(file: string): Promise<{ size: number; mtimeMs: number } | 'missing' | null> {
    if (this.stuck) return Promise.resolve(null);
    return new Promise((resolve) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        this.stuck++;
        resolve(null);
      }, STAT_TIMEOUT_MS);
      fs.stat(file)
        .then(resolve, (err) => resolve(err?.code === 'ENOENT' ? 'missing' : null))
        .finally(() => {
          clearTimeout(timer);
          if (late) this.stuck--;
        });
    });
  }

  async find(id: string): Promise<Source | null> {
    const row = this.db.get<{
      path: string; size: number; mtime: number; title: string; duration_ms: number; sample_rate: number | null; artist: string | null;
    }>(
      `SELECT t.path, t.size, t.mtime, t.title, t.duration_ms, t.sample_rate,
              (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
               WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist
       FROM tracks t WHERE t.id = ? AND t.missing_since IS NULL`,
      id,
    );
    if (!row) return null;
    const file = path.join(this.musicDir, row.path);
    const stat = await this.stat(file);
    // Gone: a 404 now, not an answer cut off mid-song that a browser then keeps.
    if (stat === 'missing') return null;
    let size = row.size;
    if (stat && (stat.size !== row.size || Math.floor(stat.mtimeMs / 1000) !== Math.floor(row.mtime / 1000))) {
      // Rewritten in place since the scan (a tag editor): serve it at its
      // real size, and have its folder scanned again.
      size = stat.size;
      this.rescanSoon(path.dirname(row.path), row.path);
    }
    return {
      path: file,
      size,
      ext: path.extname(row.path).toLowerCase(),
      title: row.title,
      artist: row.artist ?? 'Unknown Artist',
      durationMs: row.duration_ms,
      sampleRate: row.sample_rate ?? 44_100,
    };
  }

  private rescanSoon(folder: string, file: string) {
    const now = Date.now();
    if (now - (this.rescanned.get(folder) ?? 0) < 10 * 60_000) return;
    if (this.rescanned.size > 1000) this.rescanned.clear();
    this.rescanned.set(folder, now);
    this.log(`stream: ${file} changed on disk since the scan; scanning its folder again`);
    this.rescan(folder);
  }
}
