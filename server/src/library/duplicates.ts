// The same song twice in one album. It happens when an album is in the
// library more than once: the standard and the deluxe edition side by side,
// one copy in "Artist" and one in "Artist & Guest", a FLAC rip next to an
// old MP3 one. Their tags name the same album, so their songs land in it
// together and every song shows twice.
//
// One copy is listed; the others are kept and point at it (`duplicate_of`).
// Which one: the copy from the folder that holds the most of the album (the
// fullest edition), then the better sound. The copy that is listed also
// gets every artist any of the copies credits, since editions often differ
// in how completely they are tagged. Nothing in the music folder is touched,
// and a copy that was liked or put in a playlist still plays.
//
// Two songs are the same when they have the same title and the same length
// (within two seconds), and either come from different folders or sit in
// the same place on the album. Two songs of one folder that share a title
// but not a track number ("Interlude", twice) are left alone.
import path from 'node:path';
import type { Db } from '../core/db.ts';

interface Row {
  id: string;
  path: string;
  title_key: string;
  duration_ms: number;
  disc_no: number | null;
  track_no: number | null;
  codec: string | null;
  bitrate: number | null;
  bit_depth: number | null;
  sample_rate: number | null;
  mbid: string | null;
  duplicate_of: string | null;
}

const SAME_LENGTH_MS = 2000;
const LOSSLESS = /flac|alac|pcm|wav|aiff|ape|wavpack|dsd/i;

/** Marks the extra copies in every album. Returns how many songs changed (newly hidden or shown again). */
export function settleDuplicates(db: Db, log: (message: string) => void): number {
  // Albums where a title comes up more than once, and the ones that had copies marked before.
  const albums = db.all<{ album_id: string }>(
    `SELECT album_id FROM tracks WHERE missing_since IS NULL GROUP BY album_id, title_key HAVING COUNT(*) > 1
     UNION SELECT album_id FROM tracks WHERE duplicate_of IS NOT NULL`);
  let changed = 0;
  db.transaction(() => {
    // A copy whose file is gone points at nothing useful any more.
    changed += db.run('UPDATE tracks SET duplicate_of = NULL WHERE duplicate_of IS NOT NULL AND missing_since IS NOT NULL');
    for (const { album_id } of albums) changed += settleAlbum(db, album_id);
  });
  if (changed) log(`scan: ${changed} song(s) that are in an album more than once were settled`);
  return changed;
}

function settleAlbum(db: Db, albumId: string): number {
  const rows = db.all<Row>(
    `SELECT id, path, title_key, duration_ms, disc_no, track_no, codec, bitrate, bit_depth, sample_rate, mbid, duplicate_of
     FROM tracks WHERE album_id = ? AND missing_since IS NULL`, albumId);
  const folder = (r: Row) => path.dirname(r.path);
  const inFolder = new Map<string, number>();
  for (const r of rows) inFolder.set(folder(r), (inFolder.get(folder(r)) ?? 0) + 1);
  // Best first.
  const better = (a: Row, b: Row) =>
    inFolder.get(folder(b))! - inFolder.get(folder(a))! ||
    Number(LOSSLESS.test(b.codec ?? '')) - Number(LOSSLESS.test(a.codec ?? '')) ||
    (b.bit_depth ?? 0) - (a.bit_depth ?? 0) ||
    (b.sample_rate ?? 0) - (a.sample_rate ?? 0) ||
    (b.bitrate ?? 0) - (a.bitrate ?? 0) ||
    Number(!!b.mbid) - Number(!!a.mbid) ||
    (a.path < b.path ? -1 : 1);
  const same = (a: Row, b: Row) =>
    Math.abs(a.duration_ms - b.duration_ms) <= SAME_LENGTH_MS &&
    (folder(a) !== folder(b) || ((a.disc_no ?? 1) === (b.disc_no ?? 1) && a.track_no !== null && a.track_no === b.track_no));

  const pointsAt = new Map<string, string | null>(rows.map((r) => [r.id, null]));
  const byTitle = new Map<string, Row[]>();
  for (const r of rows) byTitle.set(r.title_key, [...(byTitle.get(r.title_key) ?? []), r]);
  for (const list of byTitle.values()) {
    if (list.length < 2) continue;
    list.sort(better);
    const kept: Row[] = [];
    for (const r of list) {
      const twin = kept.find((k) => same(k, r));
      if (twin) pointsAt.set(r.id, twin.id);
      else kept.push(r);
    }
  }

  let changed = 0;
  for (const r of rows) {
    const to = pointsAt.get(r.id) ?? null;
    if (to !== r.duplicate_of) {
      db.run('UPDATE tracks SET duplicate_of = ? WHERE id = ?', to, r.id);
      changed++;
    }
    // The copy that is listed credits everyone any copy credits.
    if (to) {
      db.run(
        `INSERT INTO track_artists (track_id, position, artist_id)
         SELECT ?, (SELECT COALESCE(MAX(position), -1) FROM track_artists WHERE track_id = ?) + ROW_NUMBER() OVER (ORDER BY position), artist_id
         FROM track_artists WHERE track_id = ? AND artist_id NOT IN (SELECT artist_id FROM track_artists WHERE track_id = ?)`,
        to, to, r.id, to);
    }
  }
  return changed;
}
