-- Things an admin sets in the app rather than in the environment.
-- Here: the mail server ("mail", as JSON). Its password has to be stored
-- readable, since the server signs in with it; it is as safe as this file.
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Codes sent by mail: to choose a new password ('reset'), to sign in
-- ('login'), or to prove a new address is one's own ('email', with the
-- address it was sent to). One at a time per account and purpose. Stored
-- hashed; a few wrong tries end a code.
CREATE TABLE mail_codes (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset', 'login', 'email')),
  code_hash  TEXT NOT NULL,
  email      TEXT,
  expires_at INTEGER NOT NULL,
  tries      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, purpose)
) STRICT, WITHOUT ROWID;
