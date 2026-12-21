-- Public links to a song, an album or a playlist, for people without an account.
CREATE TABLE shares (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- What is in the link. Kept as it is, so the owner can copy the link again.
  token            TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('track', 'album', 'playlist')),
  item_id          TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  -- Every link ends.
  expires_at       INTEGER NOT NULL,
  allow_download   INTEGER NOT NULL DEFAULT 0,
  -- The untouched lossless file may be streamed, not only a compressed copy.
  allow_original   INTEGER NOT NULL DEFAULT 0,
  password_hash    TEXT,
  max_plays        INTEGER,
  play_count       INTEGER NOT NULL DEFAULT 0,
  view_count       INTEGER NOT NULL DEFAULT 0,
  last_accessed_at INTEGER
) STRICT;
CREATE INDEX shares_user ON shares(user_id, created_at);

-- A visitor pressing play gets one of these; the stream is only sent for it.
-- That is what counts plays: once per press, not once per byte range.
CREATE TABLE share_plays (
  id         TEXT PRIMARY KEY,
  share_id   TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  track_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX share_plays_share ON share_plays(share_id);
