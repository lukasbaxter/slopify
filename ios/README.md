# Slopify for iPhone

A SwiftUI app for a Slopify server: Home, Search, Your Library, album and
artist pages, the player with queue and lyrics, downloads for offline, home
screen widgets. No web view and no third-party code.

The server owns the play session (what plays, the queue, which device makes
the sound). The app shows it, sends intents (play this, next, seek, move the
sound here) and, when this phone is the output, plays the current song and
reports where it is. The lock screen, Control Centre and headphone buttons
drive the same player.

Not in the app, because the server has no route for them yet: generated
playlists, Spotify import, release requests, the lyric sync tool, speakers and
casting. Playing on another Slopify device through the session is in.

| | |
|---|---|
| Needs | iOS 18+, Xcode, [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`). For the UI tests also Node 26 and ffmpeg. |
| Project | `make gen` writes `Slopify.xcodeproj` from `project.yml`. It is not committed; every file under `Slopify/` is picked up by folder. |
| Build | `make build` (simulator) |
| Unit tests | `make test` (`ONLY=SlopifyTests/<Class>` for one) |
| UI tests | `make uitest` (`ONLY=SlopifyUITests/<Suite>` for one) |
| On a phone | `make install DEVELOPMENT_TEAM=<team id>` once (kept in the git-ignored `Local.xcconfig`), then `make install`. `make install-all` does every paired iPhone over Wi-Fi and keeps trying the ones that are away. |

`SIM=<udid>` picks the simulator, `DD=<folder>` the derived-data folder.

## The server's types

`Generated/Contract.swift` is written by `tools/generate.mjs` from the
TypeScript contract in `packages/contract` (`npm run ios:contract` at the
repository root). Models and routes come from there; nothing in the app spells
a path or a response shape by hand.

## Tests

Unit tests (`SlopifyTests`) are hosted by the app and need nothing else. A few
run against a real server and are skipped without one:

```
TEST_RUNNER_SLOPIFY_TEST_SERVER=http://127.0.0.1:<port> \
TEST_RUNNER_SLOPIFY_TEST_PASSWORD=<admin password> make test
```

These play real streams through the real player: the session and every
control, what the lock screen is told, the lock screen's commands, an audio
interruption.

UI tests (`SlopifyUITests`) drive the app on a simulator against a fixture
server. `make uitest` starts it (`tools/uitest-server.sh`: makes a small tagged
music folder with ffmpeg once, starts `server/` on it with fresh data, seeds
playlists, a folder, likes, plays and a second account, and runs a stand-in for
a second device), runs every suite and stops it. All suites share one base
class (`SlopifyUITests/Support`) and one set of variables,
`TEST_RUNNER_SLOPIFY_UITEST_*`; without them every UI test is skipped.
`UITEST_SHOTS=<folder>` keeps a screenshot of every step. `JourneyUITests`
walks the whole app in one go, from a first start to signing out and in again.

To run against a server you started yourself:

```
tools/uitest-server.sh 18765 /tmp/slopify-uitest      # prints its address
TEST_RUNNER_SLOPIFY_UITEST_SERVER=http://127.0.0.1:18765 \
TEST_RUNNER_SLOPIFY_UITEST_PASSWORD=uitest-password-1 \
TEST_RUNNER_SLOPIFY_UITEST_PASSWORD2=uitest-password-2 \
xcodebuild -project Slopify.xcodeproj -scheme Slopify -destination 'id=<udid>' test -only-testing:SlopifyUITests
tools/uitest-server.sh stop /tmp/slopify-uitest
```

A debug build can be started signed in, for a look at a screen without typing:
see `Slopify/App/DebugLaunch.swift` (`SLOPIFY_DEBUG_SERVER`, `_USER`,
`_PASSWORD`, `_ROUTE`, passed as `SIMCTL_CHILD_<NAME>` to `xcrun simctl launch`).

## Layout

| Folder | What |
|---|---|
| `Generated` | the server's types and routes (generated) |
| `Slopify/App` | the composition root (`AppModel`), the shell, navigation, swipe back, the widget feed |
| `Slopify/Core` | the API client, sign-in and addresses, the session socket, likes, settings, playlists, the offline store |
| `Slopify/Player` | the player on the server's session, AVFoundation output, gapless and crossfade, the lock screen |
| `Slopify/Design` | colours, type, icons, translations, shared rows, menus and sheets |
| `Slopify/Features` | the screens: sign-in, Home, Search, Library, album and artist, now playing, account |
| `Shared`, `SlopifyWidgets` | the home screen widgets and what the app leaves for them |
| `tools` | the contract generator, the UI tests' fixture server, `install-all.sh` |
