-- Listens brought in from elsewhere (ListenBrainz, Koito) for songs that are
-- not in the library. Kept, so the history is whole when exported again, and
-- turned into plays when the song arrives or the listener says which song it is.
CREATE TABLE unmatched_plays (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  played_at      INTEGER NOT NULL,
  -- The normalised title and artist the listen is matched by.
  match_key      TEXT NOT NULL,
  title          TEXT NOT NULL,
  artist         TEXT NOT NULL,
  album          TEXT,
  duration_ms    INTEGER NOT NULL DEFAULT 0,
  client         TEXT,
  recording_mbid TEXT,
  release_mbid   TEXT,
  -- JSON arrays: every artist's name, and their MusicBrainz ids where known.
  artists        TEXT NOT NULL DEFAULT '[]',
  artist_mbids   TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (user_id, played_at, match_key)
) STRICT, WITHOUT ROWID;
CREATE INDEX unmatched_plays_key ON unmatched_plays(user_id, match_key);
