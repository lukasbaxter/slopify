-- Two-step sign-in: a code from an authenticator app after the password.
-- The secret has to be stored readable (the server computes the same codes
-- from it); it is as safe as the database file is.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
-- A secret being set up: it counts only once a code from it was given.
ALTER TABLE users ADD COLUMN totp_pending TEXT;
-- The time step of the last code used, so that no code works twice.
ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;

-- Codes for when the phone is gone. Each works once. Stored hashed.
CREATE TABLE recovery_codes (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  PRIMARY KEY (user_id, code_hash)
) STRICT, WITHOUT ROWID;

-- An address for the account, set by an admin. Nothing is ever sent to it;
-- it is how a single-sign-on identity finds its account.
ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX users_email ON users(lower(email)) WHERE email IS NOT NULL;
