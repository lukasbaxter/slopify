-- The music library: what the scanner found in the music folder.
--
-- Each table has `num`, SQLite's own row number, and `id`, the random id
-- the API uses. Ids are not derived from names or file contents, so they
-- survive renames and retags and cannot be guessed.

CREATE TABLE artists (
  num         INTEGER PRIMARY KEY,
  id          TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  -- The name folded for comparing ("The  Beatles" = "the beatles"); one artist per key.
  name_key    TEXT NOT NULL UNIQUE,
  sort_name   TEXT NOT NULL,
  mbid        TEXT,
  art         TEXT,
  -- Kept by the scanner so lists never count live.
  album_count INTEGER NOT NULL DEFAULT 0,
  track_count INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE albums (
  num         INTEGER PRIMARY KEY,
  id          TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  title_key   TEXT NOT NULL,
  sort_title  TEXT NOT NULL,
  artist_id   TEXT NOT NULL REFERENCES artists(id),
  year        INTEGER,
  art         TEXT,
  mbid        TEXT,
  added_at    INTEGER NOT NULL,
  track_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (artist_id, title_key)
) STRICT;

CREATE TABLE tracks (
  num           INTEGER PRIMARY KEY,
  id            TEXT NOT NULL UNIQUE,
  -- Relative to the music folder, with forward slashes.
  path          TEXT NOT NULL UNIQUE,
  mtime         INTEGER NOT NULL,
  size          INTEGER NOT NULL,
  -- Hash of the file size and three samples of its bytes. Recognises a file
  -- that was moved or renamed without reading all of it.
  quick_hash    TEXT NOT NULL,
  title         TEXT NOT NULL,
  title_key     TEXT NOT NULL,
  album_id      TEXT NOT NULL REFERENCES albums(id),
  track_no      INTEGER,
  disc_no       INTEGER,
  year          INTEGER,
  duration_ms   INTEGER NOT NULL,
  codec         TEXT,
  bitrate       INTEGER,
  sample_rate   INTEGER,
  bit_depth     INTEGER,
  channels      INTEGER,
  art           TEXT,
  mbid          TEXT,
  added_at      INTEGER NOT NULL,
  -- Set when the file is no longer there. The row stays, so likes, playlist
  -- places and plays are still attached if the file comes back.
  missing_since INTEGER
) STRICT;
CREATE INDEX tracks_album ON tracks(album_id);
CREATE INDEX tracks_quick_hash ON tracks(quick_hash);

-- Who is credited on a track, in order. A real table instead of a list in a
-- text column, so "tracks by this artist" is an index lookup.
CREATE TABLE track_artists (
  track_id  TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  artist_id TEXT NOT NULL REFERENCES artists(id),
  PRIMARY KEY (track_id, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX track_artists_artist ON track_artists(artist_id);

CREATE TABLE genres (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
) STRICT;

CREATE TABLE track_genres (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id),
  PRIMARY KEY (track_id, genre_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX track_genres_genre ON track_genres(genre_id);

-- Pictures, stored as files named by the SHA-256 of their bytes.
CREATE TABLE artwork (
  id         TEXT PRIMARY KEY,
  mime       TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE scans (
  id          INTEGER PRIMARY KEY,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  files       INTEGER NOT NULL DEFAULT 0,
  added       INTEGER NOT NULL DEFAULT 0,
  changed     INTEGER NOT NULL DEFAULT 0,
  moved       INTEGER NOT NULL DEFAULT 0,
  removed     INTEGER NOT NULL DEFAULT 0,
  -- Why the scan failed, or why it did not mark missing files.
  note        TEXT
) STRICT;

-- Small facts the server keeps about itself, e.g. the library version.
CREATE TABLE server_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Full-text search over tracks, albums and artists. Rebuilt by the scanner.
CREATE VIRTUAL TABLE search USING fts5(
  kind UNINDEXED,
  ref UNINDEXED,
  text,
  tokenize = 'unicode61 remove_diacritics 2'
);
