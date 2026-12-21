-- Volume normalisation: each song's measured loudness (EBU R128 integrated,
-- LUFS) and true peak (dBTP). loudness_at is set once a measurement was
-- tried, also when it failed (loudness stays NULL then, and it is retried
-- after a week). An album's figures are worked out from its tracks'.
ALTER TABLE tracks ADD COLUMN loudness REAL;
ALTER TABLE tracks ADD COLUMN true_peak REAL;
ALTER TABLE tracks ADD COLUMN loudness_at INTEGER;
ALTER TABLE albums ADD COLUMN loudness REAL;
ALTER TABLE albums ADD COLUMN true_peak REAL;
