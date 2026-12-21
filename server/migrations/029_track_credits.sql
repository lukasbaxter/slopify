-- When a song's credits were last asked of the plugins (by its MusicBrainz
-- recording id), and when to ask again if nobody knew it.
ALTER TABLE tracks ADD COLUMN credits_at INTEGER;
ALTER TABLE tracks ADD COLUMN credits_next_at INTEGER;
