-- Classical music is filed under its composer, not its performers.
-- The composer a file names in its tags:
ALTER TABLE tracks ADD COLUMN composer TEXT;
-- Which reading of the tags a row holds. When the scanner learns to read
-- something more (here: the composer), it reads the files again, once.
ALTER TABLE tracks ADD COLUMN tags_version INTEGER NOT NULL DEFAULT 1;
-- Set on an album that belongs to its composer.
ALTER TABLE albums ADD COLUMN by_composer INTEGER NOT NULL DEFAULT 0;
