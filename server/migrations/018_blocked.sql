-- Addresses that failed to sign in so often that nothing is answered to
-- them any more, until an admin lifts the block.
CREATE TABLE blocked_addresses (
  address    TEXT PRIMARY KEY,
  blocked_at INTEGER NOT NULL,
  reason     TEXT NOT NULL
) STRICT, WITHOUT ROWID;
