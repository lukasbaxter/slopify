-- The same song twice in one album (the album is in the library in two
-- folders, or as two editions, or as FLAC and MP3): one copy is listed, the
-- others point at it. Nothing is removed: a copy that was liked or put in a
-- playlist still plays.
ALTER TABLE tracks ADD COLUMN duplicate_of TEXT;
CREATE INDEX tracks_duplicate_of ON tracks (duplicate_of) WHERE duplicate_of IS NOT NULL;
-- Which edition of its album a file is from (MusicBrainz release id), when it says.
ALTER TABLE tracks ADD COLUMN release_mbid TEXT;
