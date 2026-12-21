-- Pictures the server did not find in the music folder and asked a plugin for.
-- An album's own picture (in its folder or its files) always wins over this.
ALTER TABLE albums ADD COLUMN fetched_art TEXT;
-- A wide picture for the top of the artist's page.
ALTER TABLE artists ADD COLUMN backdrop TEXT;

-- What was looked for and not found, so it is not asked again at once:
-- weekly at first, then monthly.
CREATE TABLE picture_lookups (
  kind        TEXT NOT NULL CHECK (kind IN ('album', 'artist', 'backdrop')),
  id          TEXT NOT NULL,
  tries       INTEGER NOT NULL,
  next_try_at INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
) STRICT, WITHOUT ROWID;
