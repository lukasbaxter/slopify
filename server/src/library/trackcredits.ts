// Who is on a song. A file's tags often name only the main artist: "Please
// Me" by "Cardi B", with Bruno Mars nowhere. Most files do say which
// recording they are (a MusicBrainz id), and a music database knows
// everyone on it. This asks the plugins that can answer, song by song, and
// adds the people the tags left out.
//
// What the database says comes first and in its order; whoever the tags
// credit and the database does not is kept after them. Nothing is taken
// away, and nothing in the music folder is touched. A song nobody knew is
// asked about again after a month.
import type { Db } from '../core/db.ts';
import { nameKey } from '../core/match.ts';
import type { Plugins } from '../plugins/plugins.ts';
import { upsertArtist } from './credits.ts';
import { refreshCounts, rebuildSearch } from './scanner.ts';

const AGAIN_MS = 30 * 86_400_000;

export class TrackCredits {
  private readonly db: Db;
  private readonly plugins: Plugins;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(deps: { db: Db; plugins: Plugins; now: () => number; log: (message: string) => void }) {
    this.db = deps.db;
    this.plugins = deps.plugins;
    this.now = deps.now;
    this.log = deps.log;
  }

  /** Whether any plugin that is switched on can answer. */
  get able(): boolean { return this.plugins.providers('trackCredits').length > 0; }

  counts() {
    return this.db.get<{ known: number; asked: number }>(
      `SELECT COUNT(*) AS known, COUNT(credits_at) AS asked FROM tracks WHERE missing_since IS NULL AND mbid IS NOT NULL`)!;
  }

  /** Songs that say which recording they are and are due to be asked about. */
  pending(limit: number): { id: string; mbid: string; title: string }[] {
    return this.db.all<{ id: string; mbid: string; title: string }>(
      `SELECT id, mbid, title FROM tracks
       WHERE missing_since IS NULL AND mbid IS NOT NULL AND credits_at IS NULL AND COALESCE(credits_next_at, 0) <= ?
       ORDER BY num LIMIT ?`, this.now(), limit);
  }

  /** Asks about one song. Returns how many people were added, or null when nobody could be asked (it is tried again next run). */
  async settle(track: { id: string; mbid: string; title: string }): Promise<number | null> {
    let names: string[] | null = null;
    let answered = false;
    for (const provider of this.plugins.providers('trackCredits')) {
      try {
        const got = await provider.ask({ mbid: track.mbid, title: track.title });
        answered = true;
        if (got?.length) { names = got; break; }
      } catch (err) {
        this.log(`credits: ${provider.plugin} could not be asked: ${(err as Error).message}`);
      }
    }
    if (!answered) return null;
    if (!names) {
      this.db.run('UPDATE tracks SET credits_next_at = ? WHERE id = ?', this.now() + AGAIN_MS, track.id);
      return 0;
    }
    return this.db.transaction(() => {
      const before = this.db.all<{ artist_id: string; name_key: string }>(
        `SELECT ta.artist_id, a.name_key FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = ? ORDER BY ta.position`, track.id);
      // The database's people in its order; a name the library already has keeps the library's spelling.
      const after: string[] = [];
      for (const name of names!.map((n) => n.trim()).filter(Boolean)) {
        const id = before.find((b) => b.name_key === nameKey(name))?.artist_id ?? upsertArtist(this.db, name);
        if (!after.includes(id)) after.push(id);
      }
      for (const b of before) if (!after.includes(b.artist_id)) after.push(b.artist_id);
      const added = after.length - before.length;
      if (added || after.some((id, i) => before[i]?.artist_id !== id)) {
        this.db.run('DELETE FROM track_artists WHERE track_id = ?', track.id);
        after.forEach((id, position) => this.db.run('INSERT INTO track_artists (track_id, position, artist_id) VALUES (?, ?, ?)', track.id, position, id));
      }
      this.db.run('UPDATE tracks SET credits_at = ?, credits_next_at = NULL WHERE id = ?', this.now(), track.id);
      return added;
    });
  }

  /** After a run that added people: the artists' counts and the search follow. */
  finish() {
    this.db.transaction(() => {
      refreshCounts(this.db);
      rebuildSearch(this.db);
      this.db.run(
        `INSERT INTO server_state (key, value) VALUES ('library_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(this.now()));
    });
  }
}
