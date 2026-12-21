-- The songs already suggested under a playlist, so that asking again
-- brings others. JSON array of track ids, the latest 150.
CREATE TABLE playlist_suggested (
  playlist_id TEXT PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
  track_ids   TEXT NOT NULL
) STRICT, WITHOUT ROWID;
