-- "Your Library": the order a person drags their playlists, saved albums
-- and followed artists into, and folders holding some of them (one level:
-- no folder in a folder). The same on every device.
--
-- What the library holds is not kept here, only where things are. Something
-- saved with no place shows at the top, newest first.

CREATE TABLE library_folders (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  art        TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX library_folders_user ON library_folders(user_id);

CREATE TABLE library_places (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL CHECK (kind IN ('playlist', 'album', 'artist', 'folder')),
  item_id   TEXT NOT NULL,
  -- The folder it is in, or NULL for the top level.
  folder_id TEXT REFERENCES library_folders(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, item_id)
) STRICT, WITHOUT ROWID;
