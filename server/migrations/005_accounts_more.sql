-- Profile pictures, invitations, and a record of account changes.

ALTER TABLE users ADD COLUMN avatar TEXT;

-- An invitation lets one person make their own account. Only the SHA-256 of
-- the code is stored, like sign-in tokens.
CREATE TABLE invites (
  code_hash  TEXT PRIMARY KEY,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

-- Who did what to accounts and sign-ins. Never holds passwords or tokens.
-- Names are copied in, so the record still reads after an account is deleted.
CREATE TABLE audit_events (
  id         INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,
  event      TEXT NOT NULL,
  actor_id   TEXT,
  actor_name TEXT,
  target     TEXT,
  address    TEXT,
  details    TEXT NOT NULL DEFAULT '{}'
) STRICT;
