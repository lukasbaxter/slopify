// Bringing a playlist file (.m3u, .m3u8) into an account's playlists.
// A line names a song's file; the song is found by where the file is in
// the library, else by the artist and title the line before it gives
// ("#EXTINF:215,Artist - Title").
import type { Db } from '../core/db.ts';
import { newId } from '../core/ids.ts';
import { matchKey } from './history.ts';
import type { YourLibrary } from './yourlibrary.ts';

export interface M3uOptions {
  /** The playlist's name. */
  name: string;
  /** Put it in this folder of Your Library ("Years/2016"), made where missing. */
  folder?: string;
  /** Update the playlist of that name instead of leaving it alone. */
  replace?: boolean;
  /** Only say what would happen. */
  dryRun?: boolean;
}

export interface M3uResult {
  outcome: 'created' | 'replaced' | 'left alone' | 'refused';
  why?: string;
  songs: number;
  notFound: string[];
}

/** The entries of a playlist file: the file named, and what the line before says about it. */
export function parseM3u(text: string): { file: string; label: string | null }[] {
  const out: { file: string; label: string | null }[] = [];
  let label: string | null = null;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const info = /^#EXTINF:[^,]*,(.*)$/i.exec(line);
      if (info) label = info[1]!.trim();
      continue;
    }
    let file = line;
    if (/^file:\/\//i.test(file)) {
      try {
        file = decodeURIComponent(new URL(file).pathname);
      } catch {
        // Taken as it is written.
      }
    }
    out.push({ file, label });
    label = null;
  }
  return out;
}

export function importM3u(deps: { db: Db; yourLibrary: YourLibrary; now: () => number }, userName: string, text: string, options: M3uOptions): M3uResult {
  const { db } = deps;
  const user = db.get<{ id: string }>('SELECT id FROM users WHERE name = ?', userName);
  if (!user) throw new Error(`There is no account called "${userName}"`);
  const name = options.name.trim().slice(0, 120);
  if (!name) throw new Error('The playlist needs a name');
  const folder = (options.folder ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  if (folder.length > 5) throw new Error('Folders go 5 levels deep, no further');

  // Which song each line is.
  const tracks = db.all<{ id: string; path: string; title: string; artist: string | null }>(
    `SELECT t.id, t.path, t.title,
            (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist
     FROM tracks t WHERE t.missing_since IS NULL`);
  const byPath = new Map(tracks.map((t) => [t.path.normalize('NFC'), t.id]));
  const byName = new Map<string, string | null>();
  for (const t of tracks) {
    const k = matchKey(t.title, t.artist ?? '');
    byName.set(k, byName.has(k) ? null : t.id);
  }
  const ids: string[] = [];
  const notFound: string[] = [];
  for (const entry of parseM3u(text)) {
    // The list may have been written where the music folder was somewhere else: the end of the path counts.
    const parts = entry.file.replaceAll('\\', '/').normalize('NFC').split('/').filter((p) => p && p !== '.' && p !== '..');
    let id: string | null | undefined;
    for (let i = 0; i < parts.length - 1 && !id; i++) id = byPath.get(parts.slice(i).join('/'));
    if (!id && entry.label) {
      const dash = entry.label.indexOf(' - ');
      if (dash > 0) id = byName.get(matchKey(entry.label.slice(dash + 3), entry.label.slice(0, dash)));
    }
    if (id) ids.push(id);
    else notFound.push(entry.label ? `${entry.label} (${entry.file})` : entry.file);
  }

  const existing = db.get<{ id: string }>('SELECT id FROM playlists WHERE user_id = ? AND name = ? COLLATE NOCASE', user.id, name);
  const result = (outcome: M3uResult['outcome'], why?: string): M3uResult => ({ outcome, ...(why && { why }), songs: ids.length, notFound });
  if (options.replace) {
    // A replace never quietly drops a song.
    if (!existing) return result('refused', `There is no playlist called "${name}" to replace`);
    if (notFound.length) return result('refused', 'Some of its songs are not in the library');
  } else if (existing) {
    // What someone has since changed in the app is never overwritten.
    return result('left alone', `A playlist called "${name}" exists already`);
  }
  if (!ids.length) return result('refused', 'None of its songs are in the library');
  if (options.dryRun) return result(existing ? 'replaced' : 'created');

  const now = deps.now();
  const id = existing?.id ?? newId();
  db.transaction(() => {
    // Songs the playlist had already keep the day they were added.
    const addedBefore = new Map(
      db.all<{ track_id: string; added_at: number }>('SELECT track_id, MIN(added_at) AS added_at FROM playlist_items WHERE playlist_id = ? GROUP BY track_id', id)
        .map((r) => [r.track_id, r.added_at]),
    );
    if (existing) {
      db.run('DELETE FROM playlist_items WHERE playlist_id = ?', id);
      db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', now, id);
    } else {
      db.run('INSERT INTO playlists (id, user_id, name, art, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)', id, user.id, name, now, now);
    }
    ids.forEach((trackId, position) =>
      db.run('INSERT INTO playlist_items (id, playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?, ?)', newId(), id, trackId, position, addedBefore.get(trackId) ?? now));
    if (folder.length && !existing) deps.yourLibrary.placeIn(user.id, { kind: 'playlist', id }, folder);
  });
  return result(existing ? 'replaced' : 'created');
}
