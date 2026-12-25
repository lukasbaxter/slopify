// Puts the parts of the server together. Used by the server itself, the
// command line and the tests, so all three run the same thing.
import fs from 'node:fs';
import path from 'node:path';
import { Accounts } from './auth/accounts.ts';
import { Passkeys } from './auth/passkeys.ts';
import { Plugins, type FetchLike } from './plugins/plugins.ts';
import { Pictures } from './library/pictures.ts';
import { fromPlugin } from './lyrics/timing.ts';
import { Pairing } from './auth/pairing.ts';
import { Mail } from './mail/mail.ts';
import { Audit } from './auth/audit.ts';
import { Blocklist } from './auth/blocklist.ts';
import { TrustedProxies } from './core/trustedproxies.ts';
import { TrackCredits } from './library/trackcredits.ts';
import { Events } from './core/events.ts';
import { VERSION } from './core/version.ts';
import type { Config } from './core/config.ts';
import { openDb } from './core/db.ts';
import type { Services } from './http/app.ts';
import { Artwork } from './library/artwork.ts';
import { Library } from './library/library.ts';
import { Scanner } from './library/scanner.ts';
import { readTags, type TagReader } from './library/tags.ts';
import { Lyrics, type LyricsProvider } from './lyrics/lyrics.ts';
import { FfmpegPool } from './playback/ffmpeg.ts';
import { Loudness } from './playback/loudness.ts';
import { Sources } from './playback/sources.ts';
import { Tickets } from './playback/tickets.ts';
import { Transcoder } from './playback/transcoder.ts';
import { Mixer } from './reco/mixer.ts';
import { Pickers, type PICK_TIMEOUTS } from './reco/pickers.ts';
import { libraryReader } from './plugins/reader.ts';
import { Mixes } from './reco/mixes.ts';
import { Genres } from './library/genres.ts';
import { Outputs } from './session/outputs.ts';
import { Sessions } from './session/sessions.ts';
import { Shares } from './share/shares.ts';
import { History } from './user/history.ts';
import { ServerInfo } from './core/serverinfo.ts';
import { addBuiltinTasks } from './tasks/builtin.ts';
import { Scheduler } from './tasks/scheduler.ts';
import { Likes } from './user/likes.ts';
import { Playlists } from './user/playlists.ts';
import { Plays } from './user/plays.ts';
import { Hidden } from './user/hidden.ts';
import { Prefs } from './user/prefs.ts';
import { Scrobbling, type Fetch } from './user/scrobbling.ts';
import { YourLibrary } from './user/yourlibrary.ts';

export interface ServiceOptions {
  /** Tests: what plugins reach instead of the internet. */
  pluginFetch?: FetchLike;
  dbFile?: string;
  now?: () => number;
  log?: (message: string) => void;
  /** Tests replace how a file's tags are read. */
  readTags?: TagReader;
  /** Tests replace where lyrics are looked up. */
  lyricsProviders?: LyricsProvider[];
  /** Tests make shuffling repeatable. */
  random?: () => number;
  /** Tests stand in for the services that plays are sent on to. */
  fetch?: Fetch;
  /** Tests shorten how long a plugin that picks songs may take. */
  pickTimeouts?: Partial<typeof PICK_TIMEOUTS>;
}

export function createServices(config: Config, options: ServiceOptions = {}): Services {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.log(message));
  const db = openDb(options.dbFile ?? path.join(config.dataDir, 'slopify.db'));
  const artwork = new Artwork(db, config.dataDir, config.cacheDir);
  const accounts = new Accounts(db, config, now);
  const plugins = new Plugins({ db, log, version: VERSION, ...(options.pluginFetch && { fetch: options.pluginFetch }) });
  const scanner = new Scanner({
    db,
    artwork,
    musicDir: config.musicDir,
    readTags: options.readTags ?? readTags,
    concurrency: config.scanConcurrency,
    log,
    now,
  });
  const sources = new Sources(
    db,
    config.musicDir,
    (folder) => void scanner.scan({ only: [folder] }).catch((err) => log(`rescan ${folder}: ${err.message}`)),
    log,
  );
  const pool = new FfmpegPool(config.transcodeConcurrency);
  const transcoder = new Transcoder({
    cacheDir: config.cacheDir,
    maxBytes: config.cacheMaxBytes,
    pool,
    log,
    fileOf: async (id) => (await sources.find(id))?.path ?? null,
  });
  const library = new Library(db);
  const playlists = new Playlists(db, library, artwork, now);
  const likes = new Likes(db, library, now);
  const plays = new Plays(db, library, playlists, now);
  const loudness = new Loudness({ db, sources, pool, now, log });
  const lyrics = new Lyrics({
    db,
    musicDir: config.musicDir,
    // What a plugin answers is text; here it becomes lines.
    providers: () => [
      ...(options.lyricsProviders ?? []),
      ...plugins.providers('lyrics').map(({ plugin, ask }) => ({
        name: plugin,
        find: async (song: Parameters<typeof ask>[0]) => fromPlugin(await ask(song)),
      })),
    ],
    saveToLibrary: config.saveToLibrary,
    now,
    log,
  });
  const scheduler = new Scheduler(db, now, log);
  const history = new History(db, now);
  const genres = new Genres(db);
  const pictures = new Pictures({ db, artwork, plugins, musicDir: config.musicDir, saveToLibrary: config.saveToLibrary, now, log });
  const trackCredits = new TrackCredits({ db, plugins, now, log });
  addBuiltinTasks(scheduler, { config, scanner, transcoder, loudness, lyrics, history, genres, db, now, pictures, trackCredits, log });
  const prefs = new Prefs(db, now);
  const pickers = new Pickers({ db, plugins, now, log, ...(options.pickTimeouts && { timeouts: options.pickTimeouts }) });
  const mixer = new Mixer({ db, now, pickers, ...(options.random && { random: options.random }) });
  const mixes = new Mixes({ db, mixer, genres, now, ...(options.random && { random: options.random }) });
  const sessions = new Sessions({ db, library, likes, playlists, plays, prefs, mixer, pickers, now, ...(options.random && { random: options.random }) });
  const scrobbling = new Scrobbling({ db, config, plays, now, log, ...(options.fetch && { fetch: options.fetch }) });
  // What plugins may read, and where their tasks are listed. A plugin's task
  // runs beside the others: it asks a service of its own, it does not walk the disks.
  plugins.attach({
    library: libraryReader({ db, sources, listening: () => sessions.listening() }),
    async scan(folders) {
      for (const f of folders) {
        const full = path.resolve(config.musicDir, f);
        if (!full.startsWith(config.musicDir + path.sep)) throw new Error(`"${f}" is not a folder inside the music folder`);
        if (!fs.existsSync(full)) throw new Error(`there is no "${f}" in Slopify's music folder`);
      }
      // A scan that is running may have passed these folders already: wait for it, then look.
      while (scanner.isRunning) await scanner.scan().catch(() => undefined);
      if (!folders.length) return 0;
      const r = await scanner.scan({ only: folders });
      return r.added + r.changed + r.moved;
    },
    setTask(pluginId, task) {
      scheduler.remove(`plugin-${pluginId}`);
      if (!task) return;
      scheduler.add({
        id: `plugin-${pluginId}`,
        name: task.name,
        description: task.description,
        schedule: task.daily ? { mode: 'daily', at: task.daily } : { mode: 'off' },
        alongside: true,
        ...(task.info && { info: () => task.info!() }),
        run: (ctx) => task.run((text) => ctx.step(text)),
      });
    },
  });
  const tickets = new Tickets(db, accounts, now);
  const proxies = new TrustedProxies(db, { proxies: config.trustedProxies, hops: config.trustedProxyHops, header: config.trustedProxyHeader });
  const server = new ServerInfo(db, config, now, proxies);
  const outputs = new Outputs({ db, plugins, sessions, sources, tickets, accounts, address: () => server.lanUrl, now, log });
  return {
    lyrics,
    sessions,
    outputs,
    scrobbling,
    loudness,
    scheduler,
    config,
    db,
    log,
    accounts,
    passkeys: new Passkeys(db, config, accounts, now),
    plugins,
    pictures,
    trackCredits,
    pairing: new Pairing(accounts, now),
    mail: new Mail({ db, config, accounts, now, plugins, log }),
    library,
    likes,
    yourLibrary: new YourLibrary(db, playlists, likes, artwork, now),
    playlists,
    plays,
    prefs,
    mixer,
    mixes,
    genres,
    shares: new Shares({ db, config, library, prefs, now }),
    history,
    server,
    proxies,
    hidden: new Hidden(db, now),
    audit: new Audit(db, now),
    blocklist: new Blocklist({ db, now, log, after: config.loginBlockAfter, minutes: config.loginBlockMinutes }),
    events: new Events(),
    artwork,
    scanner,
    sources,
    pool,
    transcoder,
    tickets,
  };
}
