// Puts the parts of the server together. Used by the server itself, the
// command line and the tests, so all three run the same thing.
import path from 'node:path';
import { Accounts } from './auth/accounts.ts';
import type { Config } from './core/config.ts';
import { openDb } from './core/db.ts';
import type { Services } from './http/app.ts';
import { Artwork } from './library/artwork.ts';
import { Library } from './library/library.ts';
import { Scanner } from './library/scanner.ts';
import { readTags, type TagReader } from './library/tags.ts';

export interface ServiceOptions {
  dbFile?: string;
  now?: () => number;
  log?: (message: string) => void;
  /** Tests replace how a file's tags are read. */
  readTags?: TagReader;
}

export function createServices(config: Config, options: ServiceOptions = {}): Services {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.log(message));
  const db = openDb(options.dbFile ?? path.join(config.dataDir, 'slopify.db'));
  const artwork = new Artwork(db, config.dataDir);
  return {
    config,
    db,
    log,
    accounts: new Accounts(db, config, now),
    library: new Library(db),
    artwork,
    scanner: new Scanner({
      db,
      artwork,
      musicDir: config.musicDir,
      readTags: options.readTags ?? readTags,
      concurrency: config.scanConcurrency,
      log,
      now,
    }),
  };
}
