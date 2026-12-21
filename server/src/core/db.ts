// The database: one SQLite file, opened with Node's built-in driver.
//
// The schema is the numbered .sql files in server/migrations, applied in
// order. SQLite remembers how many have been applied in `user_version`.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

const MIGRATIONS_DIR = path.join(import.meta.dirname, '../../migrations');

export function listMigrations(dir = MIGRATIONS_DIR): { name: string; sql: string }[] {
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
}

export class Db {
  readonly raw: DatabaseSync;

  constructor(file: string) {
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL');
    this.raw.exec('PRAGMA synchronous = NORMAL');
    this.raw.exec('PRAGMA foreign_keys = ON');
    this.raw.exec('PRAGMA busy_timeout = 5000');
  }

  /**
   * Compiled statements, kept by their text. Compiling one for every call
   * was slow, and each left native memory behind until the garbage collector
   * got to it: a scan of 100,000 files grew the process to a gigabyte.
   * The oldest is dropped past a limit, because some statements are built
   * with a varying number of placeholders.
   */
  private readonly statements = new Map<string, StatementSync>();

  private statement(sql: string): StatementSync {
    let found = this.statements.get(sql);
    if (found) {
      // Used again: move it to the young end.
      this.statements.delete(sql);
    } else {
      found = this.raw.prepare(sql);
      if (this.statements.size >= 400) this.statements.delete(this.statements.keys().next().value!);
    }
    this.statements.set(sql, found);
    return found;
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.statement(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.statement(sql).all(...params) as T[];
  }

  /** Returns how many rows changed. */
  run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.statement(sql).run(...params).changes);
  }

  /**
   * All of it or none of it. May be used inside another transaction: the
   * inner one is then a savepoint, undone by itself if it throws.
   */
  transaction<T>(fn: () => T): T {
    const outer = this.depth === 0;
    const savepoint = `level${this.depth}`;
    this.raw.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      this.raw.exec(outer ? 'COMMIT' : `RELEASE ${savepoint}`);
      return result;
    } catch (err) {
      this.depth = outer ? 0 : this.depth - 1;
      this.raw.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw err;
    }
  }
  private depth = 0;

  get version(): number {
    return this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
  }

  close() {
    this.raw.close();
  }
}

/** Opens the database and brings its schema up to date. */
export function openDb(file: string, migrations = listMigrations()): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Db(file);
  const have = db.version;
  // A database from a newer Slopify: this build does not know its shape.
  if (have > migrations.length) {
    db.close();
    throw new Error(
      `This database is from a newer Slopify (schema ${have}; this build knows ${migrations.length}). ` +
        'Upgrade the image, or restore the backup taken before the upgrade.',
    );
  }
  for (let i = have; i < migrations.length; i++) {
    // A step and its version number land together, so a crash mid-step
    // cannot leave a half-applied schema that fails on the next start.
    db.transaction(() => {
      db.raw.exec(migrations[i]!.sql);
      db.raw.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  return db;
}
