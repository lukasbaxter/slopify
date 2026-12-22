-- Where the bars of the song start, in milliseconds (JSON array), when the
-- source of the timing says. The dots of a break in the singing light on them.
-- Null: not known.
ALTER TABLE lyrics_timing ADD COLUMN bars TEXT;
