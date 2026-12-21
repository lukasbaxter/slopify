// Puts the parts of the server together. Used by the server itself, the
// command line and the tests, so all three run the same thing.
import path from 'node:path';
import { Accounts } from './auth/accounts.ts';
import type { Config } from './core/config.ts';
import { openDb } from './core/db.ts';
import type { Services } from './http/app.ts';

export function createServices(config: Config, options: { dbFile?: string; now?: () => number } = {}): Services {
  const db = openDb(options.dbFile ?? path.join(config.dataDir, 'slopify.db'));
  return { config, db, accounts: new Accounts(db, config, options.now) };
}
