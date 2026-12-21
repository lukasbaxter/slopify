-- One of twenty broad genres for each album, worked out from its songs' tags
-- (see library/genres.ts). NULL until worked out.
ALTER TABLE albums ADD COLUMN genre TEXT;
CREATE INDEX albums_genre ON albums(genre);

-- How often a song was played by everyone, for "popular here".
CREATE INDEX plays_by_track ON plays(track_id);

-- A mix as it was put together for a listener: the same songs for the
-- listener's day, then a new selection. mix_id says which: 'daily:<artist>',
-- 'genre:<name>', 'decade:<year>', 'season:<name>', 'artist:<artist>'.
CREATE TABLE mixes (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mix_id    TEXT NOT NULL,
  -- The listener's own date, YYYY-MM-DD.
  day       TEXT NOT NULL,
  -- JSON array of track ids.
  track_ids TEXT NOT NULL,
  made_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, mix_id)
) STRICT, WITHOUT ROWID;
