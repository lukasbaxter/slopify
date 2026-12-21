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
- `slopify reset-password [name]` gives an account a new temporary password
  without the UI (run it inside the container).

Needs Node 26 or newer. There is no build step: Node runs the TypeScript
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
| `ADMIN_USER` | `admin` | Name of the first admin |
| `ADMIN_PASSWORD` | | Its password. Empty: one is generated and logged. |
| `TOKEN_TTL_DAYS` | `90` | A sign-in ends this long after its last use |
| `LOGIN_ATTEMPTS_PER_MINUTE` | `10` | Wrong passwords per address and account |
| `LOG_LEVEL` | `info` | |

## How a route is made

1. Describe it in `packages/contract/src` (path, who may call it, input, output).
2. Give it a handler in `server/src/http/routes` with `implement(route, handler)`.

The server refuses to start if a route in the contract has no handler, and
the access rule comes from the contract, so neither can be forgotten.
`npm run openapi` prints the contract as an OpenAPI document.
