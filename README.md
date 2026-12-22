# Slopify

Self-hosted music server. One container, your music folder.

**This branch is a rebuild from scratch and is not usable yet.** The working
version is on `main`.

## Layout

| Folder | What |
|---|---|
| `packages/contract` | The API contract: every route and every shape that crosses the wire. The server and all clients use this one definition. |
| `server` | The server |

## The server so far

- Accounts and sign-in.
- The library: scans the music folder (only ever reads it), keeps artists,
  albums and tracks, serves them with search and cover art. A moved or
  retagged file keeps its id.
- Streaming: the original file with byte ranges, adaptive HLS (AAC 96/160/320
  and lossless ALAC), a live MP3 encode for speakers, one-file AAC for
  offline, and downloads. Transcodes are kept in a cache with one size limit.
- Volume normalisation: every song is measured once (EBU R128); tracks
  carry their gain, and streams can be encoded with it for players that
  cannot scale audio themselves.
- The play session, one per account, owned by the server: the queue (play
  next, add, remove with undo, move), shuffle, repeat, the sleep timer, which
  device makes the sound and moving it to another. Devices send what the
  listener wants and play what the session says; the queue rules exist once,
  in `server/src/session/queue.ts`. The playing device gets the next songs
  along with the current one and keeps playing when the server is out of
  reach. Listening is logged from its reports (plays, and how each song was
  left). Live over a WebSocket at `/api/v1/session/socket`; its messages are
  `ClientMessage` and `ServerMessage` in `packages/contract/src/session.ts`.
- What plays next, picked from the library and the listener's own history
  alone (who is credited with whom, genre tags, plays, likes): autoplay when
  the queue runs out, smart shuffle, radio stations around a song, artist,
  album or playlist, an endless "Shuffle All". Hidden songs are never picked.
- Public links to a song, an album or a playlist, for people without an
  account: play in the browser, optionally download (a zip for albums),
  optional password, an end date always, an optional number of plays.
- Listening history in and out: import a ListenBrainz export (zip or
  `.jsonl`) or a Koito export, export in the same formats. Listens of songs
  the library does not have are kept and become plays when the song arrives,
  or when you say which song they are.
- Mixes on Home, the same for a day: a Daily Mix around each artist you
  play most, a mix per genre and decade, seasonal mixes in their season,
  "This Is" for your top artists. Browse by genre: every album gets one of
  twenty broad genres from its songs' tags.
- "Recommended" under a playlist: songs that go with it and are not in it.
- Keeping music on a device: per-song versions so an app knows what to
  download again, plays made offline handed in later (and still scrobbled),
  an album or playlist as one zip with a playlist file.
- Moving from the old Slopify: `slopify import-old <old slopify.db>` brings
  accounts (with their passwords), likes, playlists, listening history,
  hidden songs, share links and Your Library's order. Run it after the
  first scan; running it again adds nothing twice.
- Behind a reverse proxy: name it in `TRUSTED_PROXIES` and the server knows
  who is really calling. An admin page of facts (`/admin/connection-check`)
  says whether that is set up right.
- Guessing passwords gets an address blocked until an admin lifts it
  (`slopify unblock`); callers who are not signed in may ask only so often.
- Problem reports from the apps, for the admin to read.
- The database is backed up every night while the server runs; the newest
  ten copies are kept (see `server/src/core/backup.ts` for how to restore).
- Your Library folders can hold folders, five levels deep.
- A playlist file (.m3u8) into an account's playlists:
  `slopify import-m3u <account> <file> [--folder "A/B"] [--replace] [--dry-run]`.
- Two-step sign-in: a code from any authenticator app after the password,
  with recovery codes. Locked out: an admin turns it off for the account, or
  `slopify reset-two-step <account>`.
- Passkeys: sign in with a security key, a phone's fingerprint or face check,
  or a passkey kept in a password manager (Bitwarden, Vaultwarden, ...), with
  no password. Needs `PUBLIC_URL` to be the https address people use.
- With the mail plugin (`smtp`) switched on and pointed at a mailbox: an
  account may have an address, which signs in like its name does; a
  forgotten password is replaced with a mailed code; a mailed code signs in.
  Without it, `slopify reset-password` is the way back in.
- Quick connect, as in Jellyfin: a new device (a TV, a car) shows six digits,
  you type them on your phone where you are signed in, and it is in. The
  other way round works too: a signed-in device shows a code for a new one
  to type.
- One artist, one page, one folder. A credit naming several people ("A & B",
  "A feat. B") is filed under the first, where that artist has releases of
  their own; the others stay on the songs as contributors. Real groups
  ("Simon & Garfunkel") stay whole. The "Tidy artist folders" task moves
  albums out of folders named after several people into the primary artist's
  folder; it only reports until you switch moving on.
- Pictures the library lacks: `artist.jpg` and `backdrop.jpg` in an artist's
  folder are used; what is missing the metadata plugin looks up, and it is
  saved beside the music (`cover.jpg`, `artist.jpg`, `backdrop.jpg`).
- Scrobbling to Last.fm and to ListenBrainz (or Koito, Maloja), per account.
  Plays wait in a queue until the service has taken them; a play is sent
  once half the song or four minutes were heard.
- Pictures in sizes: `/art/<id>?size=320` is a square JPEG made on first
  request and kept in the cache folder.
- Lyrics: a `.lrc` beside the song, the song's own tags, then the lyrics
  plugin's sources. What is found is saved beside the song. Where a source
  has the time of every word or character (Mooi, for songs it has listened
  to), the line fills in as it is sung; that timing is kept in the database,
  never written into the music folder.
- Per account: liked songs, saved albums, followed artists, playlists, the
  play log with Home, top songs of each year and listening statistics, and
  settings shared between devices, and Your Library in the person's own
  order and folders.
- Scheduled tasks: one list of every background chore, with its schedule
  (every N hours, daily, weekly, when files change, or off), how it last
  went, and Run now.
- Accounts: invitations, profile pictures, household sign-ins for a home
  controller, an audit log.
- `slopify reset-password [name]` gives an account a new temporary password
  without the UI (run it inside the container).

Needs Node 26 or newer and ffmpeg. There is no build step: Node runs the TypeScript
directly, and SQLite and password hashing are built into Node.

    npm install
    npm test
    npm start          # http://localhost:8096/api/v1/health

On a first start with no accounts, an admin is created and its temporary
password is printed in the log once.

| Variable | Default | |
|---|---|---|
| `PORT` | `8096` | |
| `HOST` | `0.0.0.0` | |
| `DATA_DIR` | `./data` | The database and cover art live here |
| `MUSIC_DIR` | `./music` | The music folder. Read, never written. |
| `SCAN_CONCURRENCY` | `4` | Files read at once during a scan |
| `SAVE_TO_LIBRARY` | `1` | Lyrics that were looked up are also saved beside the music as `.lrc`. Never overwrites. `0`: the library is never written. |
| `LASTFM_API_KEY`, `LASTFM_API_SECRET` | empty | A Last.fm API account. Both empty: no Last.fm. |
| `LISTENBRAINZ_URL` | empty | Where listens go in the ListenBrainz format, e.g. `https://api.listenbrainz.org/1` or a Koito server. |
| `PUBLIC_URL` | empty | The address people outside reach the server at, e.g. `https://music.example.org`. Used to write out links for others. |
| `DOWNLOADS` | `1` | Whether songs may be downloaded to keep (files, zips, offline in the apps). `0`: playing only. |
| `SERVER_NAME` | `Slopify on <host>` | What the apps call this server. |
| `LAN_URL` | worked out | The server's address on the home network, e.g. `http://192.168.1.20:8096`. Set it when running in a container, which cannot know. |
| `TRUSTED_PROXIES` | empty | The reverse proxies in front, as addresses or networks (`172.18.0.0/16, 10.0.0.2`). Only they are believed about who is calling. |
| `TRUSTED_PROXY_HOPS` | `1` | How many proxies stand in a row. |
| `TRUSTED_PROXY_HEADER` | `x-forwarded-for` | Or `x-real-ip`, `cf-connecting-ip`. |
| `LOGIN_BLOCK_AFTER` | `20` | Failed sign-ins from one address that get it blocked. `0`: never. Addresses of private networks are never blocked. |
| `LOGIN_BLOCK_MINUTES` | `10` | ... within this many minutes. |
| `PUBLIC_REQUESTS_PER_MINUTE` | `240` | Requests one address may make without being signed in. `0`: no limit. |
| `BACKUP_DIR` | `<data>/backups` | Where the nightly copies of the database go. Best on another disk than the data. |
| `PASSKEY_ORIGINS` | empty | Besides `PUBLIC_URL`, where an app asking for a passkey may be, comma-separated (an Android app: `android:apk-key-hash:...`). |
| `APPLE_APP_IDS` | empty | Apple apps that may use this server's passkeys, as `TEAMID.bundle.id`, comma-separated. Served at `/.well-known/apple-app-site-association`. |
| `PLUGINS_DIR` | `<data>/plugins` | Where plugins of your own go: one folder each, with a `plugin.ts` or `plugin.js`. |
| `SHARING` | `1` | Public links. `0`: none can be made and none work. |
| `SHARE_MAX_DAYS` | `365` | The longest a public link may last. |
| `SHARE_MAX_ZIP_GB` | `2` | The largest album or playlist a visitor may download as one zip. |
| `CACHE_DIR` | `DATA_DIR/cache` | Transcoded streams. Can be deleted at any time. Put it on a fast disk. |
| `CACHE_MAX_GB` | `60` | The cache never grows past this; the least recently used goes first |
| `TRANSCODE_CONCURRENCY` | `2` | Songs prepared at once for someone waiting to hear them |
| `ADMIN_USER` | `admin` | Name of the first admin |
| `ADMIN_PASSWORD` | | Its password. Empty: one is generated and logged. |
| `TOKEN_IDLE_DAYS` | `30` | A sign-in on a phone, browser or TV ends when unused this long |
| `TOKEN_MAX_DAYS` | `90` | ...and at the latest this long after it was made. `0`: no such limit. Service and household sign-ins never end. |
| `LOGIN_ATTEMPTS_PER_MINUTE` | `10` | Wrong passwords per address and account |
| `LOG_LEVEL` | `info` | |

Any setting can be given as a file instead: `ADMIN_PASSWORD_FILE=/run/secrets/admin`
reads the value from that file. Use it for secrets.

## How a route is made

1. Describe it in `packages/contract/src` (path, who may call it, input, output).
2. Give it a handler in `server/src/http/routes` with `implement(route, handler)`.

The server refuses to start if a route in the contract has no handler, and
the access rule comes from the contract, so neither can be forgotten.
`npm run openapi` prints the contract as an OpenAPI document.

## The web app

`web/` is the browser app: React and TypeScript, built with Vite into
`web/dist`, which the server hands out at its own address. The Docker image
builds it. Working on it:

    npm run dev -w web        # on :5180, talking to a server on :8096

It calls the server only through the routes in `packages/contract`, so a
route that changes shape fails the type check here.

## Plugins

Slopify by itself is the streaming service: your music folder, accounts,
playback, playlists. It asks no outside service for anything. Everything
that does (looking up lyrics and pictures, and more to come) is a plugin,
switched on and set up by an admin in the app.

- The plugins that come with the server are in [`plugins/`](plugins).
  - `lyrics`: looks up lyrics in LRCLIB and your Mooi server.
  - `metadata`: finds album covers, artist pictures and backdrops in your
    Mooi server, MusicBrainz with the Cover Art Archive, Deezer and
    TheAudioDB.
  - `smtp`: sends mail through a mailbox you name.
  - `brain`: picks what plays next, finds songs that sound like a song or
    like words you type, and can make the Daily Mixes by sound, with a
    recommender you run in a container of its own ([`brain/`](brain)).
    Without it Slopify picks by its own rules, as it does whenever the
    brain is slow or down.

  `lyrics` and `metadata` are on from the start, and you rank the sources
  each asks. Switch both off and the server talks to nobody.
- Without the app: `slopify plugin` lists them, and
  `slopify plugin <id> [show | enable | disable | set <setting> <value>]`
  shows one, switches it and sets it up (inside the container). A value of
  `-` is read from standard input, for keys and passwords.
- Your own go in the plugins folder of the data directory: one folder
  each, holding a `plugin.ts` or `plugin.js`. They are read at start.
- What a plugin is and can do is one short file:
  [`server/src/plugins/api.ts`](server/src/plugins/api.ts).
- A plugin runs inside the server with all its rights. Add only ones you trust.
