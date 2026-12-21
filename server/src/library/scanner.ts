// The scanner: walks the music folder, reads each new or changed file, and
// keeps the tracks, albums and artists tables in step with what is on disk.
//
// What it promises:
//   - An unchanged file costs one `stat` and nothing else.
//   - A file that was moved or renamed keeps its id, and so its likes,
//     playlist places and plays.
//   - One unreadable file is skipped and logged; it never stops the scan.
//   - A music folder that has half-vanished (a dropped network share) is
//     not treated as thousands of deleted songs.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../core/db.ts';
import { newId } from '../core/ids.ts';
import { nameKey, sortKey } from '../core/match.ts';
import { composerAlbum, isClassical, settleClassical } from './classical.ts';
import { creditParts, settleCredits, upsertArtist } from './credits.ts';
import { settleDuplicates } from './duplicates.ts';

/** Goes up when the scanner reads something more from a file's tags: every file is then read again, once. 2: the composer. */
const TAGS_VERSION = 3;
import type { Artwork } from './artwork.ts';
import { featuredIn, type FileTags, type TagReader } from './tags.ts';

export const AUDIO_EXTENSIONS = new Set([
  '.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.aiff', '.aif', '.wma', '.ape', '.wv',
]);
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'artwork'];
const COVER_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

export interface ScanOptions {
  /** Folders inside the music folder to scan instead of all of it. */
  only?: string[];
  onProgress?: (filesSeen: number) => void;
}

export interface ScanResult {
  files: number;
  added: number;
  changed: number;
  moved: number;
  removed: number;
  ms: number;
  /** Set when missing files were not marked, with the reason. */
  note: string | null;
}

interface KnownTrack {
  tags_version: number;
  id: string;
  path: string;
  mtime: number;
  size: number;
  quick_hash: string;
  title_key: string;
  duration_ms: number;
  missing_since: number | null;
}

export interface ScannerDeps {
  db: Db;
  artwork: Artwork;
  musicDir: string;
  readTags: TagReader;
  concurrency: number;
  log: (message: string) => void;
  now: () => number;
}

/** Every audio file under `dir`. Counts folders it could not read. */
async function* walk(dir: string, errors: { count: number }): AsyncGenerator<string> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    errors.count++;
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, errors);
    else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) yield full;
  }
}

/**
 * A cheap fingerprint of a file: its size and three 64 KiB samples (start,
 * middle, end). Identical for a moved or renamed file, and it reads 192 KiB
 * instead of the whole song.
 */
export async function quickHash(file: string, size: number): Promise<string> {
  const SAMPLE = 64 * 1024;
  const hash = crypto.createHash('sha1').update(String(size));
  const handle = await fs.open(file, 'r');
  try {
    const offsets = size <= SAMPLE * 3 ? [0] : [0, Math.floor(size / 2) - SAMPLE / 2, size - SAMPLE];
    const length = size <= SAMPLE * 3 ? size : SAMPLE;
    for (const offset of offsets) {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset);
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

// Whole seconds: a copy (rsync, a NAS) keeps whole seconds, and comparing
// milliseconds made every copied file look changed.
const seconds = (ms: number) => Math.floor(ms / 1000);

export class Scanner {
  private readonly deps: ScannerDeps;
  private running: Promise<ScanResult> | null = null;
  /** Files seen so far by the scan in progress. */
  progress = 0;

  constructor(deps: ScannerDeps) {
    this.deps = deps;
  }

  get isRunning() {
    return this.running !== null;
  }

  /** Starts a scan, or joins the one already running. */
  scan(options: ScanOptions = {}): Promise<ScanResult> {
    if (this.running) return this.running;
    this.progress = 0;
    this.running = this.record(options).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Runs a scan and writes its row in `scans`, also when it fails. */
  private async record(options: ScanOptions): Promise<ScanResult> {
    const { db, now } = this.deps;
    const started = now();
    db.run('INSERT INTO scans (started_at) VALUES (?)', started);
    const scanId = db.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    try {
      const result = await this.run(options, started);
      db.run(
        `UPDATE scans SET finished_at = ?, files = ?, added = ?, changed = ?, moved = ?, removed = ?, note = ? WHERE id = ?`,
        now(), result.files, result.added, result.changed, result.moved, result.removed, result.note, scanId,
      );
      return result;
    } catch (err) {
      // An unfinished row would read as a scan running forever.
      db.run('UPDATE scans SET finished_at = ?, note = ? WHERE id = ?', now(), String((err as Error).message ?? err).slice(0, 500), scanId);
      throw err;
    }
  }

  private async run(options: ScanOptions, started: number): Promise<ScanResult> {
    const { db, musicDir, log } = this.deps;
    const relative = (file: string) => path.relative(musicDir, file).split(path.sep).join('/');
    const roots = options.only?.length ? options.only.map((d) => path.resolve(musicDir, d)) : [musicDir];
    const scopes = roots.map(relative);
    const inScope = (p: string) => scopes.some((s) => s === '' || p === s || p.startsWith(`${s}/`));

    // 1. What is on disk.
    const walkErrors = { count: 0 };
    const files: string[] = [];
    for (const root of roots) for await (const file of walk(root, walkErrors)) files.push(file);
    const present = new Set(files.map(relative));

    // 2. What the database has. A track whose file is not where it was is a
    //    candidate for "this new file is that one, moved".
    const known = new Map<string, KnownTrack>();
    const strays = new Map<string, KnownTrack[]>(); // by quick hash
    for (const row of db.all<KnownTrack>(
      'SELECT id, path, mtime, size, quick_hash, title_key, duration_ms, missing_since, tags_version FROM tracks',
    )) {
      known.set(row.path, row);
      if (!present.has(row.path) && (row.missing_since !== null || inScope(row.path))) {
        strays.set(row.quick_hash, [...(strays.get(row.quick_hash) ?? []), row]);
      }
    }
    const takeStray = (tags: FileTags, hash: string): KnownTrack | null => {
      const claim = (row: KnownTrack) => {
        const list = strays.get(row.quick_hash)!;
        list.splice(list.indexOf(row), 1);
        return row;
      };
      const same = strays.get(hash)?.[0];
      if (same) return claim(same);
      // Moved and retagged at once: same title and length, give or take a second.
      const key = nameKey(tags.title);
      for (const list of strays.values()) {
        const row = list.find((r) => r.title_key === key && Math.abs(r.duration_ms - tags.durationMs) <= 1000);
        if (row) return claim(row);
      }
      return null;
    };

    // 3. Read the new and changed files, a few at a time. Reading is the slow
    //    part (network shares); the database writes in between are instant.
    const counts = { files: 0, added: 0, changed: 0, moved: 0, removed: 0 };
    const covers = new CoverFinder(this.deps);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const file = files[next++];
        if (!file) return;
        this.progress = ++counts.files;
        if (counts.files % 200 === 0) options.onProgress?.(counts.files);
        try {
          await this.one(file, relative(file), known, takeStray, covers, counts);
        } catch (err) {
          log(`scan: skipped ${file}: ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, this.deps.concurrency) }, worker));

    // 4. Files that are gone. Guarded: unreadable folders or an implausibly
    //    empty walk mean a dropped mount, not deleted songs.
    let note: string | null = null;
    const gone = [...strays.values()].flat().filter((r) => r.missing_since === null);
    const knownInScope = [...known.values()].filter((r) => r.missing_since === null && inScope(r.path)).length;
    if (walkErrors.count) {
      note = `Missing files not marked: ${walkErrors.count} folder(s) could not be read`;
    } else if (knownInScope > 0 && gone.length > knownInScope / 2) {
      note = `Missing files not marked: only ${knownInScope - gone.length} of ${knownInScope} known files were found`;
    } else {
      db.transaction(() => {
        for (const row of gone) db.run('UPDATE tracks SET missing_since = ? WHERE id = ?', started, row.id);
      });
      counts.removed = gone.length;
    }
    if (note) log(`scan: ${note}`);

    // 5. Credits that name several artists go to their primary artist; classical albums to their composer.
    // Then the songs an album holds more than once: one copy of each is listed.
    const settled = settleCredits(db, log) + settleClassical(db, log) + settleDuplicates(db, log);

    // 6. Counts, covers and search follow from the tracks.
    if (counts.added || counts.changed || counts.moved || counts.removed || settled) {
      db.transaction(() => {
        refreshCounts(db);
        rebuildSearch(db);
        db.run(
          `INSERT INTO server_state (key, value) VALUES ('library_version', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          String(this.deps.now()),
        );
      });
    }
    return { ...counts, ms: this.deps.now() - started, note };
  }

  private async one(
    file: string,
    rel: string,
    known: Map<string, KnownTrack>,
    takeStray: (tags: FileTags, hash: string) => KnownTrack | null,
    covers: CoverFinder,
    counts: { added: number; changed: number; moved: number },
  ) {
    const { db, readTags, log, now } = this.deps;
    const stat = await fs.stat(file);
    const here = known.get(rel);
    if (here && here.missing_since === null && seconds(here.mtime) === seconds(stat.mtimeMs) && here.size === stat.size && here.tags_version === TAGS_VERSION) {
      return; // unchanged
    }

    const tags = await readTags(file);
    // Under a second is not a song (a stub left by a broken download).
    if (tags.durationMs < 1000) {
      log(`scan: not a song (under a second): ${file}`);
      return;
    }
    const hash = await quickHash(file, stat.size);
    const art = await covers.find(file, tags);

    // Which row is this file? The one at its path, else one that went
    // missing and matches, else a new one.
    const moved = here ? null : takeStray(tags, hash);
    const id = here?.id ?? moved?.id ?? newId();

    db.transaction(() => {
      // A credit that was settled to be several people (see credits.ts): the
      // album is the first one's, and the others are on its songs too.
      const people = (credit: string) => creditParts(db, credit) ?? [credit];
      // Classical: a song joins its composer's album when that album is filed by composer (classical.ts).
      const composer = isClassical(tags) && composerAlbum(db, tags.composers[0]!, tags.album) ? tags.composers[0]! : null;
      const albumCredit = composer ? [composer, ...people(tags.albumArtist)] : people(tags.albumArtist);
      const names: string[] = [];
      // Guests the title names ("... feat. Cardi B") are credited too: many files leave them out of the artist tag.
      for (const name of [...tags.artists.flatMap(people), ...featuredIn(tags.title), ...albumCredit.slice(1)]) {
        if (!names.some((n) => nameKey(n) === nameKey(name))) names.push(name);
      }
      const artistIds = names.map((name) => upsertArtist(db, name));
      const albumArtistId = upsertArtist(db, albumCredit[0]!);
      const albumId = upsertAlbum(db, tags.album, albumArtistId, tags.year, now());
      const fields = [
        rel, Math.floor(stat.mtimeMs), stat.size, hash, tags.title, nameKey(tags.title), albumId,
        tags.trackNo, tags.discNo, tags.year, tags.durationMs, tags.codec, tags.bitrate,
        tags.sampleRate, tags.bitDepth, tags.channels, art, tags.mbid, tags.releaseMbid, tags.composers[0] ?? null, TAGS_VERSION,
      ];
      if (here || moved) {
        db.run(
          `UPDATE tracks SET path = ?, mtime = ?, size = ?, quick_hash = ?, title = ?, title_key = ?, album_id = ?,
             track_no = ?, disc_no = ?, year = ?, duration_ms = ?, codec = ?, bitrate = ?, sample_rate = ?,
             bit_depth = ?, channels = ?, art = ?, mbid = COALESCE(?, mbid), release_mbid = ?, composer = ?, tags_version = ?, missing_since = NULL,
             credits_at = NULL, credits_next_at = NULL
           WHERE id = ?`,
          ...fields, id,
        );
      } else {
        db.run(
          `INSERT INTO tracks (path, mtime, size, quick_hash, title, title_key, album_id, track_no, disc_no, year,
             duration_ms, codec, bitrate, sample_rate, bit_depth, channels, art, mbid, release_mbid, composer, tags_version, id, added_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ...fields, id, now(),
        );
      }
      db.run('DELETE FROM track_artists WHERE track_id = ?', id);
      artistIds.forEach((artistId, position) =>
        db.run('INSERT INTO track_artists (track_id, position, artist_id) VALUES (?, ?, ?)', id, position, artistId),
      );
      db.run('DELETE FROM track_genres WHERE track_id = ?', id);
      for (const genre of tags.genres) {
        db.run('INSERT OR IGNORE INTO genres (name) VALUES (?)', genre);
        db.run(
          'INSERT OR IGNORE INTO track_genres (track_id, genre_id) SELECT ?, id FROM genres WHERE name = ?',
          id, genre,
        );
      }
    });

    if (moved) counts.moved++;
    else if (here) counts.changed++;
    else counts.added++;
  }
}

/** Finds a song's cover: an image in its folder first, else the one inside the file. */
class CoverFinder {
  private readonly deps: ScannerDeps;
  private readonly byFolder = new Map<string, Promise<string | null>>();

  constructor(deps: ScannerDeps) {
    this.deps = deps;
  }

  async find(file: string, tags: FileTags): Promise<string | null> {
    const dir = path.dirname(file);
    // One lookup per folder, shared by every song in it.
    if (!this.byFolder.has(dir)) this.byFolder.set(dir, this.folderCover(dir));
    const folder = await this.byFolder.get(dir)!;
    if (folder) return folder;
    return tags.picture ? this.deps.artwork.store(tags.picture, this.deps.now()) : null;
  }

  private async folderCover(dir: string): Promise<string | null> {
    try {
      // Files only: a folder can be called "cover.jpg" too.
      const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => !e.isDirectory());
      const names = new Map(entries.map((e) => [e.name.toLowerCase(), e.name]));
      for (const base of COVER_NAMES) {
        for (const ext of COVER_EXTENSIONS) {
          const hit = names.get(base + ext);
          if (hit) return this.deps.artwork.store(await fs.readFile(path.join(dir, hit)), this.deps.now());
        }
      }
    } catch (err) {
      this.deps.log(`scan: cover in ${dir} not read: ${(err as Error).message}`);
    }
    return null;
  }
}

function upsertAlbum(db: Db, title: string, artistId: string, year: number | null, now: number): string {
  const key = nameKey(title);
  const found = db.get<{ id: string }>('SELECT id FROM albums WHERE artist_id = ? AND title_key = ?', artistId, key);
  if (found) {
    if (year !== null) db.run('UPDATE albums SET year = COALESCE(year, ?) WHERE id = ?', year, found.id);
    return found.id;
  }
  const id = newId();
  db.run(
    'INSERT INTO albums (id, title, title_key, sort_title, artist_id, year, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, title, key, sortKey(title), artistId, year, now,
  );
  return id;
}

/** Counts, lengths and covers kept as columns, so lists never add things up live. */
export function refreshCounts(db: Db) {
  db.raw.exec(`
    UPDATE albums SET
      track_count = (SELECT COUNT(*) FROM tracks t WHERE t.album_id = albums.id AND t.missing_since IS NULL AND t.duplicate_of IS NULL),
      duration_ms = (SELECT COALESCE(SUM(t.duration_ms), 0) FROM tracks t WHERE t.album_id = albums.id AND t.missing_since IS NULL AND t.duplicate_of IS NULL),
      -- Its own picture (in its folder or files), else one a plugin found for it.
      art = COALESCE((SELECT t.art FROM tracks t WHERE t.album_id = albums.id AND t.missing_since IS NULL AND t.duplicate_of IS NULL AND t.art IS NOT NULL
             ORDER BY t.disc_no, t.track_no, t.path LIMIT 1), fetched_art);
    UPDATE artists SET
      album_count = (SELECT COUNT(*) FROM albums al WHERE al.artist_id = artists.id AND al.track_count > 0),
      track_count = (SELECT COUNT(*) FROM tracks t WHERE t.missing_since IS NULL AND t.duplicate_of IS NULL AND (
                       t.id IN (SELECT track_id FROM track_artists WHERE artist_id = artists.id)
                       OR t.album_id IN (SELECT id FROM albums WHERE artist_id = artists.id)));
  `);
}

/** Refills the search index from the tables. A few hundred thousand rows take under a second. */
export function rebuildSearch(db: Db) {
  db.raw.exec(`
    DELETE FROM search;
    INSERT INTO search (kind, ref, text)
      SELECT 'track', t.id, t.title || ' ' || al.title || ' ' ||
             COALESCE((SELECT group_concat(a.name, ' ') FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
                       WHERE ta.track_id = t.id), '')
      FROM tracks t JOIN albums al ON al.id = t.album_id WHERE t.missing_since IS NULL AND t.duplicate_of IS NULL;
    INSERT INTO search (kind, ref, text)
      SELECT 'album', al.id, al.title || ' ' || a.name
      FROM albums al JOIN artists a ON a.id = al.artist_id WHERE al.track_count > 0;
    INSERT INTO search (kind, ref, text)
      SELECT 'artist', id, name FROM artists WHERE track_count > 0 OR album_count > 0;
  `);
}
