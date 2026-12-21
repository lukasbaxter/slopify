// Files carry thousands of different genre tags ("Southern Hip Hop",
// "Post-Grunge", ...). For browsing and for mixes every album is given one
// of twenty broad genres, by a vote of its songs' tags.
import type { Db } from '../core/db.ts';

export const OTHER = 'Other';

/**
 * The broad genres and what tags belong to each. The first that fits wins,
 * so the order matters: "Pop Rap" is Hip-Hop, "Alternative R&B" is R&B,
 * "Afro-Cuban Jazz" is Jazz, "Progressive House" is Dance.
 */
const RULES: [string, RegExp][] = [
  ['K-Pop', /\bk-?pop\b|korean/],
  ['Soundtrack', /soundtrack|\bscore\b|\bost\b|musical|video ?game|anime|\bfilm\b|show ?tunes|stage (&|and) screen/],
  ['Classical', /classical|baroque|romanticism|\bopera\b|symphon|chamber|orchestral|choral|concerto|early music|medieval|renaissance|minimalism/],
  ['Jazz', /jazz|bebop|\bbop\b|\bswing\b|big band|bossa|fusion|dixieland/],
  ['Latin', /latin|reggaeton|salsa|bachata|cumbia|merengue|tango|samba|mariachi|\bbanda\b|corrido|urbano|flamenco|\bmpb\b|tropical/],
  ['Afrobeats', /afro|amapiano|highlife/],
  ['Reggae', /reggae|dancehall|\bdub\b|\bska\b|rocksteady/],
  ['Metal', /metal|grindcore|deathcore|djent|\bdoom\b|thrash/],
  ['Hip-Hop', /hip[- ]?hop|\brap\b|\btrap\b|\bdrill\b|grime|crunk|boom bap|dirty south|g-funk|hyphy|horrorcore/],
  ['R&B', /r ?& ?b|\brnb\b|rhythm (and|&) blues|new jack swing|quiet storm/],
  ['Pop', /\b(dance|electro|synth|teen|bubblegum|euro)[- ]?pop\b/],
  ['Soul & Funk', /soul|funk|motown|boogie|gospel/],
  ['Blues', /blues/],
  ['Country', /country|americana|bluegrass|honky|\bwestern\b/],
  ['Folk', /folk|singer[- ]songwriter|celtic|acoustic|traditional|\bworld\b/],
  ['Dance', /dance|house|techno|trance|\bedm\b|dubstep|drum (and|&|n) bass|\bdnb\b|garage|hardstyle|\brave\b|\bclub\b|jungle|breakbeat|disco/],
  ['Electronic', /electro|ambient|synth|\bidm\b|downtempo|chill|trip[- ]?hop|vaporwave|industrial/],
  ['Alternative', /alternative|indie|grunge|\bemo\b|shoegaze|punk|goth|britpop|new wave|lo-?fi|experimental|art rock|dream pop/],
  ['Rock', /rock|hardcore/],
  ['Pop', /pop|ballad|easy listening|schlager|chanson|adult contemporary/],
];

/** Every broad genre, in the order they are listed for browsing. */
export const GENRES = [
  'Pop', 'Hip-Hop', 'R&B', 'Rock', 'Metal', 'Alternative', 'Electronic', 'Dance', 'Jazz', 'Classical',
  'Country', 'Folk', 'Latin', 'Reggae', 'Blues', 'Soul & Funk', 'K-Pop', 'Afrobeats', 'Soundtrack', OTHER,
];

/** The broad genre a tag belongs to. */
export function broadGenre(tag: string): string {
  const t = tag.toLowerCase().trim();
  return RULES.find(([, rule]) => rule.test(t))?.[0] ?? OTHER;
}

export class Genres {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Gives every album its broad genre: the one most of its songs' tags
   * belong to; without tags, the one most of its artist's other albums
   * have; failing that, Other. Returns how many albums changed.
   */
  settle(): number {
    const broad = new Map(this.db.all<{ id: number; name: string }>('SELECT id, name FROM genres').map((g) => [g.id, broadGenre(g.name)]));
    const votes = new Map<string, Map<string, number>>();
    for (const row of this.db.all<{ album: string; genre: number; n: number }>(
      `SELECT t.album_id AS album, tg.genre_id AS genre, COUNT(*) AS n
       FROM track_genres tg JOIN tracks t ON t.id = tg.track_id WHERE t.missing_since IS NULL AND t.duplicate_of IS NULL GROUP BY t.album_id, tg.genre_id`)) {
      const genre = broad.get(row.genre) ?? OTHER;
      if (genre === OTHER) continue;
      let tally = votes.get(row.album);
      if (!tally) votes.set(row.album, (tally = new Map()));
      tally.set(genre, (tally.get(genre) ?? 0) + row.n);
    }
    // Most votes; between equals, the one listed first.
    const winner = (tally: Map<string, number>) =>
      [...tally].sort((a, b) => b[1] - a[1] || GENRES.indexOf(a[0]) - GENRES.indexOf(b[0]))[0]![0];
    const albums = this.db.all<{ id: string; artist: string; genre: string | null }>('SELECT id, artist_id AS artist, genre FROM albums');
    const own = new Map<string, string>();
    const byArtist = new Map<string, Map<string, number>>();
    for (const album of albums) {
      const tally = votes.get(album.id);
      if (!tally) continue;
      const genre = winner(tally);
      own.set(album.id, genre);
      let artist = byArtist.get(album.artist);
      if (!artist) byArtist.set(album.artist, (artist = new Map()));
      artist.set(genre, (artist.get(genre) ?? 0) + 1);
    }
    let changed = 0;
    this.db.transaction(() => {
      for (const album of albums) {
        const artist = byArtist.get(album.artist);
        const genre = own.get(album.id) ?? (artist ? winner(artist) : OTHER);
        if (genre !== album.genre) changed += this.db.run('UPDATE albums SET genre = ? WHERE id = ?', genre, album.id);
      }
    });
    return changed;
  }

  /** Works the genres out if a new album has none yet. Cheap when there is nothing to do. */
  ensure(): void {
    if (this.db.get('SELECT 1 FROM albums WHERE genre IS NULL LIMIT 1')) this.settle();
  }

  /** The broad genres that have albums, with how much is in each. */
  list(): { name: string; albums: number; tracks: number; art: string | null }[] {
    this.ensure();
    const rows = this.db.all<{ name: string; albums: number; tracks: number; art: string | null }>(
      `SELECT genre AS name, COUNT(*) AS albums, SUM(track_count) AS tracks,
              (SELECT a2.art FROM albums a2 WHERE a2.genre = a.genre AND a2.art IS NOT NULL ORDER BY a2.added_at DESC LIMIT 1) AS art
       FROM albums a WHERE track_count > 0 GROUP BY genre`);
    return rows.sort((a, b) => GENRES.indexOf(a.name) - GENRES.indexOf(b.name));
  }
}
