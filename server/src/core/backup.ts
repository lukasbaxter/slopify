// Backups of the database. Every account, playlist, like and play lives
// only there, so it is copied regularly while the server keeps running, to
// BACKUP_DIR (default <data>/backups) as slopify-YYYY-MM-DD-HHMM.db.gz,
// and the newest few are kept.
//
// SQLite's own backup copies a consistent picture even while the database
// is being written to. Each copy is checked before it counts, and is
// written under another name until it is whole, so a crash halfway never
// leaves a file that looks like a backup.
//
// To restore: stop the server, unpack a copy over slopify.db
// (gunzip -c slopify-....db.gz > slopify.db), delete slopify.db-wal and
// slopify.db-shm beside it, start the server.
import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { Db } from './db.ts';

const NAME = /^slopify-\d{4}-\d{2}-\d{2}-\d{4}\.db\.gz$/;

/** The finished backups in a folder, newest first (the names sort by time). */
export function listBackups(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => NAME.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

export async function backupDatabase(db: Db, dir: string, options: { keep: number; now: number }) {
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(options.now);
  const two = (n: number) => String(n).padStart(2, '0');
  const name = `slopify-${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}.db.gz`;
  const file = path.join(dir, name);
  const copy = path.join(dir, `${name.slice(0, -3)}.part`);
  const packed = `${file}.part`;
  const scratch = [copy, `${copy}-wal`, `${copy}-shm`, `${copy}-journal`, packed];
  for (const f of scratch) fs.rmSync(f, { force: true });
  try {
    await backup(db.raw, copy);
    const check = new DatabaseSync(copy);
    try {
      // One file by itself, with nothing beside it.
      check.exec('PRAGMA journal_mode = DELETE');
      const result = (check.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check;
      if (result !== 'ok') throw new Error(`The copy is damaged: ${result}`);
    } finally {
      check.close();
    }
    await pipeline(fs.createReadStream(copy), zlib.createGzip({ level: 6 }), fs.createWriteStream(packed));
    fs.renameSync(packed, file);
  } finally {
    for (const f of scratch) fs.rmSync(f, { force: true });
  }
  // Old ones go only now that a good new one exists: a failing night never eats them.
  const old = listBackups(dir).slice(Math.max(1, Math.floor(options.keep)));
  for (const n of old) fs.rmSync(path.join(dir, n), { force: true });
  return { file, bytes: fs.statSync(file).size, kept: listBackups(dir).length, removed: old.length };
}
