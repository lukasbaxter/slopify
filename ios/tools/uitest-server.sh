#!/bin/bash
# Starts the fixture server the UI tests run against and prints its address.
#   uitest-server.sh <port> <work folder>        start (stops the one this folder started before)
#   uitest-server.sh stop <work folder>          stop it
# The work folder gets the music (made once, with ffmpeg), the server's data (fresh every
# start), its log and the process ids. The library and the account state are the same on
# every start: see uitest-music.sh, uitest-seed.mjs and uitest-words. Beside the server runs a stand-in
# for a second device (uitest-device.mjs), so the sound can be moved somewhere.
# Accounts: admin / $UITEST_PASSWORD and $UITEST_USER2 / $UITEST_PASSWORD2 (defaults below).
set -euo pipefail
export PATH="/opt/homebrew/bin:$PATH"
HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER="$HERE/../../server"
PASSWORD="${UITEST_PASSWORD:-uitest-password-1}"
USER2="${UITEST_USER2:-robin}"
PASSWORD2="${UITEST_PASSWORD2:-uitest-password-2}"

stop() {
  for f in "$1/server.pid" "$1/device.pid"; do
    [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true
    rm -f "$f"
  done
}
if [ "${1:-}" = stop ]; then stop "${2:?work folder}"; exit 0; fi

PORT="${1:?port}"; WORK="${2:?work folder}"
mkdir -p "$WORK"; WORK="$(cd "$WORK" && pwd)"
stop "$WORK"
[ -f "$WORK/music/.made-1" ] || { "$HERE/uitest-music.sh" "$WORK" && touch "$WORK/music/.made-1"; }
rm -rf "$WORK/data"
# A pretend lyrics source that has one song timed word by word (uitest-seed.mjs switches it on).
mkdir -p "$WORK/data/plugins" && cp -R "$HERE/uitest-words" "$WORK/data/plugins/"

ADDRESS="http://127.0.0.1:$PORT"
# No sign-in limits: every test signs in, and one of them with a wrong password.
(cd "$SERVER" && exec env DATA_DIR="$WORK/data" MUSIC_DIR="$WORK/music" SAVE_TO_LIBRARY=0 PORT="$PORT" HOST=127.0.0.1 ADMIN_PASSWORD="$PASSWORD" \
  LOGIN_ATTEMPTS_PER_MINUTE=100000 LOGIN_BLOCK_AFTER=0 PUBLIC_REQUESTS_PER_MINUTE=0 SERVER_NAME="UI test server" \
  nohup node src/main.ts) > "$WORK/server.log" 2>&1 < /dev/null &
echo $! > "$WORK/server.pid"
node "$HERE/uitest-seed.mjs" "$ADDRESS" "$PASSWORD" "$USER2" "$PASSWORD2" >&2 || { stop "$WORK"; exit 1; }
nohup node "$HERE/uitest-device.mjs" "$ADDRESS" admin "$PASSWORD" > "$WORK/device.log" 2>&1 < /dev/null &
echo $! > "$WORK/device.pid"
echo "$ADDRESS"
