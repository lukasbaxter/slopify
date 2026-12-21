-- Lyrics, one row per song that has any (or is known to be instrumental).
CREATE TABLE lyrics (
  track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('synced', 'plain', 'instrumental')),
  -- Where they came from: 'file' (a .lrc beside the song), 'tag', or a provider's name.
  source     TEXT NOT NULL,
  -- JSON: [{ startMs, text, parts? }]
  lines      TEXT NOT NULL,
  -- For source 'file': the .lrc's modification time, to notice an edit.
  file_mtime INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

-- Songs that were looked up and had none: when to look again.
CREATE TABLE lyrics_lookups (
  track_id    TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  tries       INTEGER NOT NULL,
  first_at    INTEGER NOT NULL,
  next_try_at INTEGER NOT NULL
) STRICT;
