#!/bin/sh
# Starts as root only long enough to make the folders the server writes
# belong to the user it runs as (PUID/PGID, default 1000:1000), then drops
# to that user. Docker creates a missing bind-mount folder as root, which
# would otherwise stop the server opening its database.
# The music folder is never touched: it is yours.
# With `user:` set in compose the container is not root and nothing is
# changed here.
set -e
if [ "$(id -u)" = 0 ]; then
  PUID="${PUID:-1000}"; PGID="${PGID:-1000}"
  for d in "${DATA_DIR:-/data}" "${CACHE_DIR:-}"; do
    [ -n "$d" ] || continue
    mkdir -p "$d"
    # A marker says the folder was made theirs once. Without it the folder
    # is walked; walking a large cache on every start took minutes.
    marker="$d/.owned-by"
    if [ "$(cat "$marker" 2>/dev/null)" != "$PUID:$PGID" ]; then
      echo "slopify: making $d owned by $PUID:$PGID"
      chown -R "$PUID:$PGID" "$d" || echo "slopify: could not chown $d; carrying on"
      echo "$PUID:$PGID" > "$marker" 2>/dev/null || true
    fi
  done
  export HOME=/tmp
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups -- "$@"
fi
exec "$@"
