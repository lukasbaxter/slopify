# Slopify

Spotify, but it is your music on your server. One container, pointed at your
music folder; everyone in the house gets an account with likes, playlists,
lyrics and mixes. Start a song on your phone and finish it on the speakers.

> **This is the `rebuild` branch**: Slopify written again from scratch. It runs
> and is used every day, but it still changes, and not everything from the
> released version is in yet. The released version is on
> [`main`](https://github.com/lukasbaxter/slopify/tree/main).

## Start

You need Docker and a folder of music. Any folder layout works.

    git clone -b rebuild https://github.com/lukasbaxter/slopify.git
    cd slopify
    cp .env.example .env            # fill in MUSIC_PATH, PUID and PGID
    docker compose up -d --build

Open `http://<this machine>:8096` and sign in as `admin`, with the password
from `docker compose logs slopify`. The library is scanned by itself.

- **Speakers and TVs:** Slopify has to be on the home network itself. Switch on
  the `COMPOSE_FILE` line in `.env`; [`compose.host.yaml`](compose.host.yaml)
  says what else to fill in.
- **Fetching music:** the same compose file can run Lidarr and slskd (Soulseek).
  If you want that, follow [the Sounbarr guide](plugins/sounbarr/README.md)
  instead of the steps above.
- **Ports, folders, the user it runs as:** all in `.env`. More settings:
  [below](#settings).
- **From the old Slopify:** `slopify import-old`, see
  [Command line](#command-line).

## What it does

**Playing**
- The original file, or AAC in three qualities, or lossless ALAC. What was
  converted is kept in a cache with a size limit.
- One session per person, on every device: see and control what plays
  anywhere, and move it to another device.
- Queue with undo, shuffle, smart shuffle, repeat, sleep timer, and the same
  loudness for every song.
- Music kept on the device for offline; what you play there is counted later.

**Finding**
- Search, genres, Daily Mixes, mixes by genre, decade and season, radio from any
  song, artist, album or playlist, and autoplay when the queue ends. All of it
  from your own library and listening; nothing is asked outside.
- Lyrics that follow along, word by word where the timing is known.
- One page per artist: "A feat. B" is filed under A, and B stays credited.

**Your things**
- Likes, saved albums, playlists, folders in folders, listening statistics, top
  songs of each year.
- Scrobbling to Last.fm and ListenBrainz (or Koito, Maloja). Listening history
  in and out in the ListenBrainz and Koito formats.
- Public links to a song, album or playlist, with an end date and optionally a
  password.

**Running it for others**
- Invitations, two-step sign-in, passkeys, and quick connect with a code for TVs.
- Guessing passwords gets an address blocked. An audit log.
- Every background task in one list, with its schedule and how it last went.
- The database is backed up every night.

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
  - `sounbarr`: gets the albums your Lidarr wants from Soulseek through your
    slskd, and has Lidarr file them. Off until you switch it on; how to set
    it up: [`plugins/sounbarr/README.md`](plugins/sounbarr/README.md).
  - `speakers`: finds and plays on speakers and TVs in the house.
  - `smtp`: sends mail through a mailbox you name.
  - `brain`: picks what plays next, finds songs that sound like a song or
    like words you type, and can make the Daily Mixes by sound, with a
    recommender you run in a container of its own ([`brain/`](brain)).
    Without it Slopify picks by its own rules, as it does whenever the
    brain is slow or down.

  `lyrics` and `metadata` are on from the start, and you rank the sources
  each asks. Switch both off and the server talks to nobody.
- Your own go in the plugins folder of the data directory: one folder
  each, holding a `plugin.ts` or `plugin.js`. They are read at start.
- What a plugin is and can do is one short file:
  [`server/src/plugins/api.ts`](server/src/plugins/api.ts).
- A plugin runs inside the server with all its rights. Add only ones you trust.

## Command line

In the container: `docker compose exec slopify slopify <command>`.

| Command | |
|---|---|
| `reset-password [name]` | A new temporary password for an account |
| `reset-two-step <account>` | Switches two-step sign-in off for someone locked out |
| `users` | The accounts |
| `scan <folder>...` | Reads these folders of the library now |
| `import-m3u <account> <file> [--name N] [--folder "A/B"] [--replace] [--dry-run]` | A playlist file into an account's playlists |
| `import-old <old slopify.db>` | Accounts, likes, playlists, history and more from the old Slopify. After the first scan; running it again adds nothing twice. |
| `plugin [id] [show \| enable \| disable \| set <setting> <value>]` | Lists the plugins, shows one, switches it, sets it up. A value of `-` is read from standard input, for keys and passwords. |
| `unblock [address]` | Lists blocked addresses, or lets one in again |

## Settings

With Docker, folders, ports and the user are in `.env`. The settings here go in
a file `slopify.env` beside `compose.yaml`, one `NAME=value` a line; then
`docker compose up -d`. `PORT`, `DATA_DIR` and `MUSIC_DIR` are set by the compose
file already.

| Variable | Default | |
|---|---|---|
| `PORT` | `8096` | |
| `HOST` | `0.0.0.0` | |
| `DATA_DIR` | `./data` | The database and cover art live here |
| `MUSIC_DIR` | `./music` | The music folder. Your songs are never changed; lyrics and pictures that were looked up are saved beside them (`SAVE_TO_LIBRARY`), and the "Tidy artist folders" task moves albums only if you switch that on. |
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

## Working on it

| Folder | What |
|---|---|
| `packages/contract` | Every route and every shape that crosses the wire, defined once for the server and all clients |
| `server` | The server |
| `web` | The browser app |
| `ios` | The iPhone app (SwiftUI) |
| `plugins` | The plugins that come with the server |
| `brain` | The optional recommender, a container of its own |

Without Docker it needs Node 26 or newer and ffmpeg. There is no build step for
the server: Node runs the TypeScript directly, and SQLite is built into Node.

    npm install
    npm run check && npm test
    npm run build      # the web app
    npm start          # http://localhost:8096

### How a route is made

1. Describe it in `packages/contract/src` (path, who may call it, input, output).
2. Give it a handler in `server/src/http/routes` with `implement(route, handler)`.

The server refuses to start if a route in the contract has no handler, and
the access rule comes from the contract, so neither can be forgotten.
`npm run openapi` prints the contract as an OpenAPI document.

### The web app

`web/` is the browser app: React and TypeScript, built with Vite into
`web/dist`, which the server hands out at its own address. The Docker image
builds it. Working on it:

    npm run dev -w web        # on :5180, talking to a server on :8096

It calls the server only through the routes in `packages/contract`, so a
route that changes shape fails the type check here.
