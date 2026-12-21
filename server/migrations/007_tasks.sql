-- Scheduled tasks: what the admin changed, and how each last went.
-- The tasks themselves and their defaults are in the code.
CREATE TABLE task_state (
  id       TEXT PRIMARY KEY,
  -- JSON, or NULL for the task's own default.
  schedule TEXT,
  settings TEXT,
  last_run TEXT
) STRICT;
