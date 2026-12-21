-- The play log, and each person's settings.

CREATE TABLE plays (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at   INTEGER NOT NULL,
  -- Which app reported it ("web", "ios", "import", ...). For display only.
  client      TEXT,
  -- What the listener picked this song from: 'album', 'playlist' or
  -- 'artist' and its id. NULL when nothing was picked (autoplay, a mix).
  source_kind TEXT,
  source_id   TEXT,
  -- An id the device made up for this play, so a report sent twice (a retry,
  -- an offline queue flushed again) is counted once whatever its timestamp.
  event_id    TEXT,
  -- How long they actually listened, when the device says. Scrobbling uses it.
  listened_ms INTEGER,
  PRIMARY KEY (user_id, played_at, track_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX plays_track ON plays(user_id, track_id, played_at);
CREATE UNIQUE INDEX plays_event ON plays(user_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX plays_source ON plays(user_id, source_kind, source_id, played_at) WHERE source_kind IS NOT NULL;

-- Settings the apps keep per person, as one JSON object.
CREATE TABLE prefs (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  json       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
