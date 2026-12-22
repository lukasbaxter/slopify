// What a plugin may read of the library and of how people listen (the
// `Library` of api.ts). Reading only: nothing here writes, and a song's
// file is handed out to be sent, not to be opened for writing.
import type { Db } from '../core/db.ts';
import { AUDIO_MIME } from '../playback/files.ts';
import type { Sources } from '../playback/sources.ts';
import type { Library, ListenRow, PlayRow, SongRow, TasteRow } from './api.ts';

const page = (limit: number, most: number) => Math.min(most, Math.max(1, Math.floor(limit) || most));

export function libraryReader(deps: { db: Db; sources: Sources; listening: () => boolean }): Library {
  const { db } = deps;
  return {
    songs(after, limit) {
      const rows = db.all<{
        seq: number; id: string; title: string; year: number | null; durationMs: number; addedAt: number;
        albumId: string; albumTitle: string; artists: string; genres: string;
      }>(
        `SELECT t.num AS seq, t.id, t.title, t.year, t.duration_ms AS durationMs, t.added_at AS addedAt, t.album_id AS albumId, al.title AS albumTitle,
                (SELECT json_group_array(json_object('id', x.id, 'name', x.name)) FROM
                   (SELECT a.id, a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position) x) AS artists,
                (SELECT json_group_array(g.name) FROM track_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.track_id = t.id) AS genres
         FROM tracks t JOIN albums al ON al.id = t.album_id WHERE t.num > ? ORDER BY t.num LIMIT ?`,
        Math.max(0, Math.floor(after) || 0), page(limit, 5000),
      );
      return rows.map((r): SongRow => ({
        seq: r.seq, id: r.id, title: r.title, artists: JSON.parse(r.artists) as SongRow['artists'], album: { id: r.albumId, title: r.albumTitle },
        genres: JSON.parse(r.genres) as string[], year: r.year, durationMs: r.durationMs, addedAt: r.addedAt,
      }));
    },
    // A second copy of a song in its album is not a song of its own.
    songIds: () => db.all<{ id: string }>('SELECT id FROM tracks WHERE missing_since IS NULL AND duplicate_of IS NULL').map((r) => r.id),
    plays(after, limit) {
      const from = after ?? { at: -1, listener: '', song: '' };
      return db.all<PlayRow>(
        `SELECT user_id AS listener, track_id AS song, played_at AS at, client FROM plays
         WHERE (played_at, user_id, track_id) > (?, ?, ?) ORDER BY played_at, user_id, track_id LIMIT ?`,
        from.at, from.listener, from.song, page(limit, 50_000),
      );
    },
    playCount: () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM plays')!.n,
    listens(after, limit) {
      return db
        .all<Omit<ListenRow, 'shuffled'> & { shuffled: number }>(
          `SELECT e.id AS seq, e.user_id AS listener, e.track_id AS song, e.started_at AS at, e.played_ms AS playedMs, e.end_ms AS endMs,
                  t.duration_ms AS durationMs, e.reason, e.shuffled, e.client
           FROM play_events e JOIN tracks t ON t.id = e.track_id WHERE e.id > ? ORDER BY e.id LIMIT ?`,
          Math.max(0, Math.floor(after) || 0), page(limit, 50_000),
        )
        .map((r) => ({ ...r, shuffled: r.shuffled === 1 }));
    },
    likes: () => db.all<TasteRow>('SELECT user_id AS listener, track_id AS song, liked_at AS at FROM track_likes'),
    hidden: () => db.all<TasteRow>('SELECT user_id AS listener, track_id AS song, disliked_at AS at FROM track_dislikes'),
    listeners: () => db.all<{ id: string }>('SELECT id FROM users').map((r) => r.id),
    async audio(songId) {
      const source = await deps.sources.find(songId);
      return source && { path: source.path, size: source.size, type: AUDIO_MIME[source.ext] ?? 'application/octet-stream' };
    },
    listening: deps.listening,
    timeZone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}
