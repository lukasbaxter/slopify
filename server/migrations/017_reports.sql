-- Problem reports people send from the apps ("something went wrong"), with
-- the app's recent log lines. Read by an admin.
CREATE TABLE reports (
  id         TEXT PRIMARY KEY,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_name  TEXT NOT NULL,
  -- What the app said it was (its User-Agent).
  device     TEXT NOT NULL,
  message    TEXT NOT NULL,
  logs       TEXT NOT NULL,
  -- JSON the app adds: its version, screen size, what was playing.
  info       TEXT NOT NULL,
  version    TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX reports_created ON reports(created_at);
