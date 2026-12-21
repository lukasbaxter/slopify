-- An account's link to a service that keeps a listening history elsewhere.
CREATE TABLE scrobble_links (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service   TEXT NOT NULL CHECK (service IN ('lastfm', 'listenbrainz')),
  -- The account's name there, where the service tells it.
  username  TEXT,
  -- Last.fm: the session key. ListenBrainz: the user token.
  secret    TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, service)
) STRICT;

-- Plays waiting to be sent. They wait here so that a service being down,
-- or the server having no internet for a day, loses nothing.
CREATE TABLE scrobble_queue (
  id          INTEGER PRIMARY KEY,
  user_id     TEXT NOT NULL,
  service     TEXT NOT NULL,
  track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at   INTEGER NOT NULL,
  tries       INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER NOT NULL,
  FOREIGN KEY (user_id, service) REFERENCES scrobble_links(user_id, service) ON DELETE CASCADE
) STRICT;
CREATE INDEX scrobble_queue_due ON scrobble_queue(next_try_at);
