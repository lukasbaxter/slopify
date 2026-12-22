"""Fill the brain's store from a copy of Slopify's database file (no server
needed): for trying a training run on a real library without a running
Slopify.
  python -m brain.devimport /path/to/slopify.db"""
import json, sqlite3, sys
from . import store

def main(path):
    s = sqlite3.connect(f"file:{path}?mode=ro", uri=True); d = store.db()
    rows = s.execute("""SELECT t.id, t.num, t.title,
        (SELECT group_concat(name, ', ') FROM (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position)),
        (SELECT json_group_array(artist_id) FROM (SELECT ta.artist_id FROM track_artists ta WHERE ta.track_id = t.id ORDER BY ta.position)),
        al.title, t.album_id,
        (SELECT json_group_array(g.name) FROM track_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.track_id = t.id),
        t.year, t.duration_ms, t.added_at, t.missing_since IS NOT NULL OR t.duplicate_of IS NOT NULL
        FROM tracks t JOIN albums al ON al.id = t.album_id""")
    d.executemany("""INSERT OR REPLACE INTO tracks (id, seq, title, artist, artist_ids, album, album_id, genres, year, duration_ms, added_at, gone)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", rows)
    d.executemany("INSERT OR IGNORE INTO plays (user_id, track_id, at, client) VALUES (?, ?, ?, ?)",
                  s.execute("SELECT user_id, track_id, played_at, client FROM plays"))
    d.executemany("INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", s.execute(
        """SELECT e.id, e.user_id, e.track_id, e.started_at, e.played_ms, e.end_ms, t.duration_ms, e.reason, CASE e.shuffled WHEN 1 THEN 'on' ELSE 'off' END, e.client
           FROM play_events e JOIN tracks t ON t.id = e.track_id"""))
    d.execute("DELETE FROM taste")
    d.executemany("INSERT OR IGNORE INTO taste VALUES (?, ?, 'like', ?)", s.execute("SELECT user_id, track_id, liked_at FROM track_likes"))
    d.executemany("INSERT OR IGNORE INTO taste VALUES (?, ?, 'dislike', ?)", s.execute("SELECT user_id, track_id, disliked_at FROM track_dislikes"))
    d.commit()
    print({k: d.execute(f"SELECT COUNT(*) FROM {k}").fetchone()[0] for k in ("tracks", "plays", "events", "taste")})

if __name__ == "__main__":
    main(sys.argv[1])
