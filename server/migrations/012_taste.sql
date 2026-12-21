-- Songs a listener has hidden ("don't play this"). Never picked for them by
-- autoplay, radio, mixes or recommendations. Playing one on purpose still works.
CREATE TABLE track_dislikes (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  disliked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id)
) STRICT, WITHOUT ROWID;

-- A radio station as it was last put together for a listener: the same
-- songs for a day, then a new selection.
CREATE TABLE radios (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seed_kind TEXT NOT NULL CHECK (seed_kind IN ('track', 'artist', 'album', 'playlist')),
  seed_id   TEXT NOT NULL,
  -- JSON array of track ids.
  track_ids TEXT NOT NULL,
  made_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, seed_kind, seed_id)
) STRICT, WITHOUT ROWID;
