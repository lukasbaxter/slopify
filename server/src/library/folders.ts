// One folder per artist; for classical music, per composer. An album filed under a folder named after several
// people ("Aaron Smith & Indiblu/Give Me More") belongs in its primary
// artist's folder ("Aaron Smith/Give Me More"). This finds such albums and,
// when told to, moves them: the album's folder is renamed into place, whole,
// with everything in it. Nothing is ever deleted or overwritten; a folder
// left empty by the moves is removed, one with anything still in it stays.
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../core/db.ts';
import { nameKey } from '../core/match.ts';
import { looseParts } from './credits.ts';

/** A name as a folder would carry it: characters a file system does not take are left out. */
export const folderKey = (s: string) => nameKey(s).replace(/[\\/:*?"<>|\uFF1A\uFF0F\uFF1F.]/g, '').replace(/\s+/g, ' ').trim();
const folderName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');

/** The folder an album is in ("Artist/Album"), when all its songs are under one such folder and no other album's are; else null. */
export function albumFolder(db: Db, albumId: string): string | null {
  const tops = new Set<string>();
  for (const t of db.all<{ path: string }>('SELECT path FROM tracks WHERE album_id = ? AND missing_since IS NULL', albumId)) {
    const parts = t.path.split('/');
    if (parts.length < 3) return null;
    tops.add(`${parts[0]}/${parts[1]}`);
  }
  if (tops.size !== 1) return null;
  const [dir] = [...tops] as [string];
  const others = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE substr(path, 1, ?) = ? AND album_id != ?', dir.length + 1, `${dir}/`, albumId)!.n;
  return others ? null : dir;
}

/** The artist's own folder: the one named after them that holds an album of theirs. Null when they have none. */
export function artistFolder(db: Db, artistId: string): string | null {
  const artist = db.get<{ name: string }>('SELECT name FROM artists WHERE id = ?', artistId);
  const wanted = artist ? folderKey(artist.name) : '';
  if (!wanted) return null;
  for (const al of db.all<{ id: string }>('SELECT id FROM albums WHERE artist_id = ? AND track_count > 0', artistId)) {
    const top = albumFolder(db, al.id)?.split('/')[0];
    if (top && folderKey(top) === wanted) return top;
  }
  return null;
}

export interface Move { artist: string; from: string; to: string }
export interface TidyResult { moves: Move[]; moved: number; skipped: string[]; emptied: number }

/** Finds the albums that sit in a folder named after several people, the first being the album's artist; moves them when `move` is set. */
export async function tidyArtistFolders(db: Db, musicDir: string, opts: { move: boolean; log: (m: string) => void; step?: (label: string, done: number) => void }): Promise<TidyResult> {
  const result: TidyResult = { moves: [], moved: 0, skipped: [], emptied: 0 };
  // Folders at the top of the music folder, by the name they stand for.
  const existing = new Map<string, string>();
  for (const e of await fsp.readdir(musicDir, { withFileTypes: true })) if (e.isDirectory() && !existing.has(folderKey(e.name))) existing.set(folderKey(e.name), e.name);

  const albums = db.all<{ id: string; artist: string; by_composer: number }>(
    "SELECT al.id, a.name AS artist, al.by_composer FROM albums al JOIN artists a ON a.id = al.artist_id WHERE al.track_count > 0 AND a.name_key != 'various artists' ORDER BY a.sort_name, al.sort_title");
  for (const album of albums) {
    const dir = albumFolder(db, album.id);
    if (!dir) continue;
    const [top, name] = dir.split('/') as [string, string];
    const wanted = folderKey(album.artist);
    if (!wanted || folderKey(top) === wanted) continue;
    // A classical album goes to its composer's folder from wherever it is; any other only out of a folder named after several people, the first of them its artist.
    const named = looseParts(top);
    if (!album.by_composer && (named.length < 2 || folderKey(named[0]!) !== wanted)) continue;
    const home = existing.get(wanted) ?? folderName(album.artist);
    if (!home || folderKey(home) !== wanted) continue;
    result.moves.push({ artist: album.artist, from: dir, to: `${home}/${name}` });
  }
  if (!opts.move) return result;

  const left = new Set<string>();
  for (const [i, m] of result.moves.entries()) {
    opts.step?.(`Moving ${m.from}`, i / result.moves.length);
    const [from, to] = [path.join(musicDir, m.from), path.join(musicDir, m.to)];
    try {
      if (await fsp.stat(to).then(() => true, () => false)) {
        result.skipped.push(`${m.from}: ${m.to} is already there`);
        continue;
      }
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.rename(from, to);
      db.run('UPDATE tracks SET path = ? || substr(path, ?) WHERE substr(path, 1, ?) = ?', `${m.to}/`, m.from.length + 2, m.from.length + 1, `${m.from}/`);
      opts.log(`folders: moved ${m.from} to ${m.to}`);
      result.moved++;
      left.add(m.from.split('/')[0]!);
    } catch (err) {
      result.skipped.push(`${m.from}: ${(err as Error).message}`);
    }
  }
  // Only an empty folder can be removed this way; one with anything in it stays.
  for (const top of left) {
    if (await fsp.rmdir(path.join(musicDir, top)).then(() => true, () => false)) result.emptied++;
    else result.skipped.push(`${top}: not empty, left in place`);
  }
  for (const s of result.skipped) opts.log(`folders: ${s}`);
  return result;
}
