-- Lyrics timed below the line: every word, and where the source has it every
-- character, for a line that fills in as it is sung. Kept apart from the
-- lyrics themselves: those may come from a .lrc beside the song, this only
-- ever from a lyrics provider.
CREATE TABLE lyrics_timing (
  track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  -- 1: the source checked the timing against the recording itself.
  verified   INTEGER NOT NULL,
  -- Who made the timing.
  source     TEXT NOT NULL,
  -- Gzipped JSON (a song is some 90 kB as text):
  -- [{ startMs, endMs, text, words: [{ startMs, endMs, text, chars?: [{ char, startMs, endMs }] }] }]
  lines      BLOB NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- Songs with lyrics that were asked about and had no such timing: when to ask again.
CREATE TABLE lyrics_timing_lookups (
  track_id    TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  tries       INTEGER NOT NULL,
  first_at    INTEGER NOT NULL,
  next_try_at INTEGER NOT NULL
) STRICT;
