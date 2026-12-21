// Every setting, read once from the environment at start and handed to the
// parts that need it. Nothing about any one installation belongs here; only
// defaults.
import fs from 'node:fs';
import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  /** Folder for the database and anything else that must survive. */
  dataDir: string;
  /** Things that can be made again: transcoded streams. Put it on a fast disk. */
  cacheDir: string;
  /** The cache never grows past this. The least recently used goes first. */
  cacheMaxBytes: number;
  /** Songs being prepared at once for someone waiting to hear them. */
  transcodeConcurrency: number;
  /** The music library. */
  musicDir: string;
  /**
   * Lyrics and pictures that were looked up are also saved beside the music
   * (a .lrc next to the song), so other players have them too. Nothing that
   * is already there is ever overwritten. Has no effect on a read-only library.
   */
  saveToLibrary: boolean;
  /** An LRCLIB server to ask for lyrics. Empty: do not ask one. */
  lrclibUrl: string;
  /** A Last.fm API account (https://www.last.fm/api/account/create). Both empty: no Last.fm. */
  lastfmApiKey: string;
  lastfmApiSecret: string;
  /**
   * Where listens are sent in the ListenBrainz format: ListenBrainz itself
   * (https://api.listenbrainz.org/1) or a Koito or Maloja server. Empty: nowhere.
   */
  listenbrainzUrl: string;
  /** Files read at once during a scan. */
  scanConcurrency: number;
  /**
   * The address people outside reach this server at, e.g. https://music.example.org.
   * Used to write out links that are handed to others. Empty: links are written as paths.
   */
  publicUrl: string;
  /** Public links to songs, albums and playlists. Off: none can be made and none work. */
  /** Whether songs may be downloaded to keep: for offline listening in the apps, as files and as zips. Playing is not affected. */
  downloads: boolean;
  sharing: boolean;
  /** The longest a public link may last. */
  shareMaxDays: number;
  /** The largest album or playlist a visitor may download as one zip file. */
  shareMaxZipBytes: number;
  /** Name of the first admin, created when there are no accounts. */
  adminUser: string;
  /** Its password. Empty: one is generated and printed in the log once. */
  adminPassword: string;
  /** A sign-in on a phone, browser or TV ends when unused this long... */
  tokenIdleMs: number;
  /** ...and at the latest this long after it was made. 0: no such limit. Services never expire. */
  tokenMaxMs: number;
  /** Wrong passwords allowed per address and account per minute. */
  loginAttemptsPerMinute: number;
  logLevel: string;
}

const int = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
};

/** An http(s) address with no sign-in or query in it, without a trailing slash; anything else is empty. */
function address(v: string | undefined): string {
  try {
    const url = new URL((v ?? '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function loadConfig(from: Record<string, string | undefined> = process.env): Config {
  // A secret can be given as a file instead ("ADMIN_PASSWORD_FILE=/run/secrets/..."),
  // which is how Docker and Kubernetes hand secrets to a container.
  const env = new Proxy(from, {
    get(target, name: string) {
      const file = target[`${name}_FILE`];
      return target[name] ?? (file ? fs.readFileSync(file, 'utf8').trim() : undefined);
    },
  });
  return {
    port: int(env.PORT, 8096),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    cacheDir: path.resolve(env.CACHE_DIR ?? path.join(env.DATA_DIR ?? './data', 'cache')),
    cacheMaxBytes: int(env.CACHE_MAX_GB, 60) * 1024 ** 3,
    transcodeConcurrency: int(env.TRANSCODE_CONCURRENCY, 2),
    musicDir: path.resolve(env.MUSIC_DIR ?? './music'),
    saveToLibrary: (env.SAVE_TO_LIBRARY ?? '1') !== '0',
    lrclibUrl: env.LRCLIB_URL ?? 'https://lrclib.net',
    lastfmApiKey: (env.LASTFM_API_KEY ?? '').trim(),
    lastfmApiSecret: (env.LASTFM_API_SECRET ?? '').trim(),
    listenbrainzUrl: address(env.LISTENBRAINZ_URL),
    scanConcurrency: int(env.SCAN_CONCURRENCY, 4),
    publicUrl: address(env.PUBLIC_URL),
    downloads: (env.DOWNLOADS ?? '1') !== '0',
    sharing: (env.SHARING ?? '1') !== '0',
    shareMaxDays: Math.max(1, int(env.SHARE_MAX_DAYS, 365)),
    shareMaxZipBytes: Math.min(3.9, Math.max(0.01, Number(env.SHARE_MAX_ZIP_GB ?? 2) || 2)) * 1024 ** 3,
    adminUser: env.ADMIN_USER ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? '',
    tokenIdleMs: int(env.TOKEN_IDLE_DAYS, 30) * 86_400_000,
    tokenMaxMs: int(env.TOKEN_MAX_DAYS, 90) * 86_400_000,
    loginAttemptsPerMinute: int(env.LOGIN_ATTEMPTS_PER_MINUTE, 10),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
