// Every setting, read once from the environment at start and handed to the
// parts that need it. Nothing about any one installation belongs here; only
// defaults.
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
  /** The music library. Only read, never written. */
  musicDir: string;
  /** Files read at once during a scan. */
  scanConcurrency: number;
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

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: int(env.PORT, 8096),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    cacheDir: path.resolve(env.CACHE_DIR ?? path.join(env.DATA_DIR ?? './data', 'cache')),
    cacheMaxBytes: int(env.CACHE_MAX_GB, 60) * 1024 ** 3,
    transcodeConcurrency: int(env.TRANSCODE_CONCURRENCY, 2),
    musicDir: path.resolve(env.MUSIC_DIR ?? './music'),
    scanConcurrency: int(env.SCAN_CONCURRENCY, 4),
    adminUser: env.ADMIN_USER ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? '',
    tokenIdleMs: int(env.TOKEN_IDLE_DAYS, 30) * 86_400_000,
    tokenMaxMs: int(env.TOKEN_MAX_DAYS, 90) * 86_400_000,
    loginAttemptsPerMinute: int(env.LOGIN_ATTEMPTS_PER_MINUTE, 10),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
