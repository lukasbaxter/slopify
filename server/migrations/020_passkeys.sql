-- Passkeys: signing in with a security key, a phone's fingerprint or face
-- check, or a passkey kept in a password manager. Only the public half of
-- each key is here; it cannot be used to sign in.
CREATE TABLE passkeys (
  id           TEXT PRIMARY KEY,           -- the credential's id, as the authenticator names it
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  public_key   TEXT NOT NULL,              -- as a JWK
  alg          INTEGER NOT NULL,           -- COSE: -7 ES256, -257 RS256, -8 EdDSA
  sign_count   INTEGER NOT NULL DEFAULT 0, -- a counter some keys keep, to notice copies
  transports   TEXT NOT NULL DEFAULT '[]',
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
) STRICT;
CREATE INDEX passkeys_user ON passkeys(user_id);
