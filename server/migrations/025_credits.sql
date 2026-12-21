-- Credits that name several artists ("Aaron Smith & Indiblu", "A feat. B"),
-- and who they are, first the primary artist. Once settled, a credit is
-- read the same way at every scan.
CREATE TABLE credits (
  name_key TEXT PRIMARY KEY,
  parts    TEXT NOT NULL  -- JSON list of artist names
) STRICT, WITHOUT ROWID;
