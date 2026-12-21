// Classical music is filed under its composer. A recording of Mahler's
// ninth is Mahler's, whoever conducts; the conductor, the orchestra and
// the soloists are the performers, and stay on the songs as contributors.
//
// What counts as classical: a song whose tags give a composer and a
// classical genre. An album goes to a composer when at least half its
// songs are classical and that one composer wrote at least half of it. A
// recital of many composers stays with its performers.
import type { Db } from '../core/db.ts';
import { nameKey } from '../core/match.ts';
import { moveAlbum, upsertArtist } from './credits.ts';

const CLASSICAL = /classical|baroque|opera|symphon|orchestral|chamber music|choral|concerto|renaissance|romantic era|early music/i;
// Genres with the word in them that are not this.
const NOT_CLASSICAL = /crossover|classic rock|rock opera|soap opera/i;
export const isClassicalGenre = (genre: string) => CLASSICAL.test(genre) && !NOT_CLASSICAL.test(genre);
export const isClassical = (tags: { genres: string[]; composers: string[] }) => tags.composers.length > 0 && tags.genres.some(isClassicalGenre);

/** The composer's album of this title, if there is one filed by composer: a file that arrives later joins it. */
export function composerAlbum(db: Db, composer: string, albumTitle: string): boolean {
  return !!db.get(
    `SELECT 1 FROM albums al JOIN artists a ON a.id = al.artist_id
     WHERE al.by_composer = 1 AND a.name_key = ? AND al.title_key = ?`, nameKey(composer), nameKey(albumTitle));
}

/** Files classical albums under their composer. Returns how many were moved. */
export function settleClassical(db: Db, log: (message: string) => void): number {
  const classicalGenres = db.all<{ id: number; name: string }>('SELECT id, name FROM genres').filter((g) => isClassicalGenre(g.name)).map((g) => g.id);
  if (!classicalGenres.length) return 0;
  // Per album: its songs, each with its composer when it is a classical song.
  const rows = db.all<{ album_id: string; artist_id: string; artist_key: string; composer: string | null; classical: number }>(
    `SELECT t.album_id, al.artist_id, a.name_key AS artist_key, t.composer,
            EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id AND tg.genre_id IN (${classicalGenres.join(',')})) AS classical
     FROM tracks t JOIN albums al ON al.id = t.album_id JOIN artists a ON a.id = al.artist_id
     WHERE t.missing_since IS NULL AND al.by_composer = 0
       AND al.id IN (SELECT album_id FROM tracks WHERE composer IS NOT NULL AND missing_since IS NULL)`);
  const albums = new Map<string, typeof rows>();
  for (const r of rows) albums.set(r.album_id, [...(albums.get(r.album_id) ?? []), r]);

  let moved = 0;
  for (const [albumId, tracks] of albums) {
    const by = new Map<string, { name: string; n: number }>();
    for (const t of tracks) {
      if (!t.classical || !t.composer) continue;
      const key = nameKey(t.composer);
      by.set(key, { name: by.get(key)?.name ?? t.composer, n: (by.get(key)?.n ?? 0) + 1 });
    }
    const [top] = [...by.entries()].sort((a, b) => b[1].n - a[1].n);
    if (!top || top[1].n * 2 < tracks.length) continue;
    const [composerKey, { name }] = top;
    db.transaction(() => {
      const performers = tracks[0]!.artist_id;
      let album = albumId;
      if (composerKey !== tracks[0]!.artist_key) {
        album = moveAlbum(db, albumId, upsertArtist(db, name));
        // The performers the album was filed under stay on its songs.
        for (const t of db.all<{ id: string }>('SELECT id FROM tracks WHERE album_id = ?', album)) {
          const have = db.all<{ artist_id: string }>('SELECT artist_id FROM track_artists WHERE track_id = ?', t.id);
          if (!have.some((h) => h.artist_id === performers)) {
            db.run('INSERT INTO track_artists (track_id, position, artist_id) VALUES (?, ?, ?)', t.id, have.length, performers);
          }
        }
        moved++;
      }
      db.run('UPDATE albums SET by_composer = 1 WHERE id = ?', album);
    });
  }
  if (moved) log(`scan: ${moved} classical album(s) were filed under their composer`);
  return moved;
}
