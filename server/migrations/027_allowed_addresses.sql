-- Addresses that are never blocked, however often a sign-in from them fails.
CREATE TABLE allowed_addresses (
  address  TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL,
  note     TEXT NOT NULL
) STRICT, WITHOUT ROWID;
