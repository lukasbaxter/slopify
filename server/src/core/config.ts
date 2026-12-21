// Every setting, read once from the environment at start and handed to the
// parts that need it. Nothing about any one installation belongs here; only
// defaults.
import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  /** Folder for the database and anything else that must survive. */
  dataDir: string;
  /** The music library. Only read, never written. */
  musicDir: string;
  /** Files read at once during a scan. */
  scanConcurrency: number;
  /** Name of the first admin, created when there are no accounts. */
  adminUser: string;
  /** Its password. Empty: one is generated and printed in the log once. */
  adminPassword: string;
  /** A sign-in ends this long after it was last used. */
  tokenTtlMs: number;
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
    musicDir: path.resolve(env.MUSIC_DIR ?? './music'),
    scanConcurrency: int(env.SCAN_CONCURRENCY, 4),
    adminUser: env.ADMIN_USER ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? '',
    tokenTtlMs: int(env.TOKEN_TTL_DAYS, 90) * 86_400_000,
    loginAttemptsPerMinute: int(env.LOGIN_ATTEMPTS_PER_MINUTE, 10),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
