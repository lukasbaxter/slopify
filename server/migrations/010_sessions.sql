-- Each account's play session: what is playing, where in it, the queue.
-- Kept so a device that opens with nothing of its own shows what was last
-- playing, and so a restart of the server loses nothing.
CREATE TABLE sessions (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- JSON: everything but the queue's entries (position, repeat, device, ...).
  state      TEXT NOT NULL,
  -- JSON: the queue's entries. Its own column: it is large, and changes far
  -- less often than the position does.
  entries    TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- How each listen went: how long it really played, where it was when it
-- left, and how it left. The play log (plays) only says a song was heard;
-- recommendations need the skips too.
CREATE TABLE play_events (
  id          INTEGER PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  started_at  INTEGER NOT NULL,
  played_ms   INTEGER NOT NULL,
  -- Where in the song it was when it left.
  end_ms      INTEGER NOT NULL,
  -- 'ended' (played to near its end), 'skipped' (another song came), 'stopped'.
  reason      TEXT NOT NULL CHECK (reason IN ('ended', 'skipped', 'stopped')),
  shuffled    INTEGER NOT NULL DEFAULT 0,
  client      TEXT
) STRICT;
CREATE INDEX play_events_user ON play_events(user_id, started_at);
