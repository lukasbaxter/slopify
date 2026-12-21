-- Plugins: whether each is switched on, and what an admin set for it.
-- A plugin with no row here is as its author made it (on or off by default).
CREATE TABLE plugins (
  id       TEXT PRIMARY KEY,
  enabled  INTEGER NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}'
) STRICT, WITHOUT ROWID;
