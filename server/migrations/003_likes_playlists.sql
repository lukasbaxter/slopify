-- What belongs to a person: liked songs, saved albums, followed artists and
-- playlists. Every row points at its user with ON DELETE CASCADE, so
-- deleting an account removes all of it in one statement.

CREATE TABLE track_likes (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  liked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE album_saves (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, album_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE artist_follows (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  artist_id   TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  followed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, artist_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE playlists (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  -- A picture the owner uploaded, or NULL.
  art        TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX playlists_user ON playlists(user_id);

-- One row per place in a playlist. Each has its own id, so "remove this one"
-- and "move this one" name the row itself, not a position that another
-- device may have shifted a moment ago. A song can be in a playlist twice.
CREATE TABLE playlist_items (
  id          TEXT PRIMARY KEY,
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  added_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX playlist_items_order ON playlist_items(playlist_id, position);
