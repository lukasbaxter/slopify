// One artist, one page. A credit that names several people ("Aaron Smith &
// Indiblu", "Aaron Smith Feat. Tumi") is not an artist of its own: the
// album belongs to the first named (the primary artist), and the others
// are contributors on its songs, so the apps can still show all of them.
//
// Which credits are several people?
//   - "A; B", "A / B", "A feat. B", "A vs B", "A x B": always.
//   - "A & B", "A and B", "A + B", "A with B", "A, B": only when A is an
//     artist with releases of their own in this library. So "Aaron Smith &
//     Indiblu" is two people where Aaron Smith has albums, while "8Ball &
//     MJG", "Simon & Garfunkel" and "Tyler, The Creator" stay what they are.
//
// What is decided is written down (table `credits`), so a credit is read
// the same way at every scan. Nothing in the music folder is touched.
import type { Db } from '../core/db.ts';
import { newId } from '../core/ids.ts';
import { nameKey, sortKey } from '../core/match.ts';

// Names with a separator in them that are one artist whatever else is in the library.
const KEEP_WHOLE = new Set([
  'ac/dc', 'sam & dave', 'tyler, the creator', 'earth, wind & fire', 'simon & garfunkel', 'hall & oates',
  'x ambassadors', 'above & beyond', 'above and beyond', 'florence + the machine', 'crosby, stills & nash',
  'crosby, stills, nash & young', 'emerson, lake & palmer', 'peter, paul and mary', 'blood, sweat & tears',
]);

const always = (credit: string): string[] =>
  credit
    .split(/\s*(?:;|\s\/\s|\b(?:feat|ft|featuring|vs)\.?\s+)\s*/i)
    .flatMap((chunk) => chunk.split(/\s+[xX]\s+(?=[A-Z])/))
    .map((s) => s.trim())
    .filter(Boolean);
const maybe = (credit: string): string[] => credit.split(/\s*,\s*|\s+(?:&|\+|and|with)\s+/i).map((s) => s.trim()).filter(Boolean);

/** A name split at every separator, sure or not: what a folder named "A & B" or "A, B feat. C" says. */
export const looseParts = (name: string): string[] => always(name).flatMap(maybe);

/** The artists a credit was settled to be, primary first; null when it is one artist (or not settled yet). */
export function creditParts(db: Db, credit: string): string[] | null {
  const row = db.get<{ parts: string }>('SELECT parts FROM credits WHERE name_key = ?', nameKey(credit));
  return row ? (JSON.parse(row.parts) as string[]) : null;
}

/** Mixed capitals beat all-small or all-capital; between equals, a fixed order. */
function betterSpelling(a: string, b: string): boolean {
  const mixed = (n: string) => (n !== n.toLowerCase() && n !== n.toUpperCase() ? 1 : 0);
  return mixed(a) !== mixed(b) ? mixed(a) > mixed(b) : a < b;
}

export function upsertArtist(db: Db, name: string): string {
  const key = nameKey(name);
  const found = db.get<{ id: string; name: string }>('SELECT id, name FROM artists WHERE name_key = ?', key);
  if (found) {
    // Files spell the same artist differently ("cardi b", "Cardi B"). Which file is read first
    // must not decide the name: the better spelling wins, whenever it turns up.
    if (found.name !== name && betterSpelling(name, found.name)) {
      db.run('UPDATE artists SET name = ?, sort_name = ? WHERE id = ?', name, sortKey(name), found.id);
    }
    return found.id;
  }
  const id = newId();
  db.run('INSERT INTO artists (id, name, name_key, sort_name) VALUES (?, ?, ?, ?)', id, name, key, sortKey(name));
  return id;
}

/**
 * Goes through the artists the library has and settles the ones that are
 * really several people. Their albums go to the primary artist, their
 * songs list each person, and whoever followed the pair follows the
 * primary. Returns how many credits were settled.
 */
export function settleCredits(db: Db, log: (message: string) => void): number {
  const artists = db.all<{ id: string; name: string; name_key: string }>(
    `SELECT a.id, a.name, a.name_key FROM artists a
     WHERE a.name_key NOT IN (SELECT name_key FROM credits)
       AND (EXISTS (SELECT 1 FROM albums al WHERE al.artist_id = a.id) OR EXISTS (SELECT 1 FROM track_artists ta WHERE ta.artist_id = a.id))`);
  // Who has releases of their own, as things stand before anything is changed here.
  const ownReleases = new Set(
    db.all<{ name_key: string }>(
      `SELECT a.name_key FROM artists a WHERE EXISTS (
         SELECT 1 FROM albums al JOIN tracks t ON t.album_id = al.id WHERE al.artist_id = a.id AND t.missing_since IS NULL)`,
    ).map((r) => r.name_key),
  );

  let settled = 0;
  for (const artist of artists) {
    if (KEEP_WHOLE.has(artist.name_key)) continue;
    const parts: string[] = [];
    for (const chunk of always(artist.name)) {
      const weak = KEEP_WHOLE.has(nameKey(chunk)) ? [chunk] : maybe(chunk);
      const several = weak.length > 1 && nameKey(weak[0]!) !== artist.name_key && ownReleases.has(nameKey(weak[0]!));
      for (const name of several ? weak : [chunk]) if (!parts.some((p) => nameKey(p) === nameKey(name))) parts.push(name);
    }
    if (parts.length < 2) continue;
    db.transaction(() => repoint(db, artist.id, parts));
    db.run('INSERT OR REPLACE INTO credits (name_key, parts) VALUES (?, ?)', artist.name_key, JSON.stringify(parts));
    settled++;
  }
  if (settled) log(`scan: ${settled} credit(s) naming several artists were settled to their primary artist`);
  return settled;
}

/** Gives an album to another artist. If they already have one of that title, the two become one. Returns the album's id afterwards. */
export function moveAlbum(db: Db, albumId: string, toArtistId: string): string {
  const album = db.get<{ title_key: string }>('SELECT title_key FROM albums WHERE id = ?', albumId)!;
  const twin = db.get<{ id: string }>('SELECT id FROM albums WHERE artist_id = ? AND title_key = ? AND id != ?', toArtistId, album.title_key, albumId);
  if (!twin) {
    db.run('UPDATE albums SET artist_id = ? WHERE id = ?', toArtistId, albumId);
    return albumId;
  }
  db.run('UPDATE tracks SET album_id = ? WHERE album_id = ?', twin.id, albumId);
  db.run('UPDATE OR IGNORE album_saves SET album_id = ? WHERE album_id = ?', twin.id, albumId);
  db.run("UPDATE OR IGNORE library_places SET item_id = ? WHERE kind = 'album' AND item_id = ?", twin.id, albumId);
  db.run("DELETE FROM library_places WHERE kind = 'album' AND item_id = ?", albumId);
  db.run('DELETE FROM albums WHERE id = ?', albumId);
  return twin.id;
}

/** Everything that pointed at the combined "artist" points at the people in it. */
function repoint(db: Db, combinedId: string, parts: string[]) {
  const ids = parts.map((name) => upsertArtist(db, name));
  const primary = ids[0]!;

  // Albums: to the primary artist. If they already have an album of that title, the two are one.
  for (const album of db.all<{ id: string }>('SELECT id FROM albums WHERE artist_id = ?', combinedId)) {
    moveAlbum(db, album.id, primary);
  }

  // Songs: the combined name gives way to the people, in its place; then the album's other artists.
  const tracks = db.all<{ track_id: string }>(
    `SELECT DISTINCT track_id FROM track_artists WHERE artist_id = ?
     UNION SELECT t.id FROM tracks t JOIN albums al ON al.id = t.album_id WHERE al.artist_id = ?`, combinedId, primary);
  for (const { track_id } of tracks) {
    const before = db.all<{ artist_id: string }>('SELECT artist_id FROM track_artists WHERE track_id = ? ORDER BY position', track_id).map((r) => r.artist_id);
    if (!before.includes(combinedId)) continue;
    const after = [...new Set(before.flatMap((id) => (id === combinedId ? ids : [id])))];
    db.run('DELETE FROM track_artists WHERE track_id = ?', track_id);
    after.forEach((id, position) => db.run('INSERT INTO track_artists (track_id, position, artist_id) VALUES (?, ?, ?)', track_id, position, id));
  }

  db.run('UPDATE OR IGNORE artist_follows SET artist_id = ? WHERE artist_id = ?', primary, combinedId);
  db.run('DELETE FROM artist_follows WHERE artist_id = ?', combinedId);
  db.run("UPDATE OR IGNORE library_places SET item_id = ? WHERE kind = 'artist' AND item_id = ?", primary, combinedId);
  db.run("DELETE FROM library_places WHERE kind = 'artist' AND item_id = ?", combinedId);
  // The combined row stays, empty: it is not listed, and nothing points at it any more.
  db.run('UPDATE artists SET art = NULL, backdrop = NULL WHERE id = ?', combinedId);
  db.run("DELETE FROM picture_lookups WHERE id = ? AND kind IN ('artist', 'backdrop')", combinedId);
}
