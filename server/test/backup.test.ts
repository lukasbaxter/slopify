import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import zlib from 'node:zlib';
import { backupDatabase, listBackups } from '../src/core/backup.ts';
import { Db } from '../src/core/db.ts';
import { testServer } from './helpers.ts';

test('the database is copied while in use, the copy opens, and only the newest are kept', async () => {
  const s = await testServer();
  const root = path.dirname(s.music.dir);
  // A database in a file, in use, as the real one is.
  const db = new Db(path.join(root, 'live.db'));
  db.raw.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)');
  for (let i = 0; i < 500; i++) db.run('INSERT INTO notes (text) VALUES (?)', `note ${i}`);
  const dir = path.join(root, 'backups');
  const DAY = 86_400_000;
  const t0 = Date.UTC(2027, 0, 15, 2, 30);

  const first = await backupDatabase(db, dir, { keep: 2, now: t0 });
  assert.equal(path.basename(first.file), 'slopify-2027-01-15-0230.db.gz');
  assert.deepEqual(fs.readdirSync(dir), ['slopify-2027-01-15-0230.db.gz'], 'nothing half-made is left beside it');
  // Unpacked, it is a database with everything in it, in one file.
  const restored = path.join(root, 'restored.db');
  fs.writeFileSync(restored, zlib.gunzipSync(fs.readFileSync(first.file)));
  const copy = new DatabaseSync(restored, { readOnly: true });
  assert.equal((copy.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n, 500);
  assert.equal((copy.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'delete');
  copy.close();

  db.run('INSERT INTO notes (text) VALUES (?)', 'later');
  await backupDatabase(db, dir, { keep: 2, now: t0 + DAY });
  const third = await backupDatabase(db, dir, { keep: 2, now: t0 + 2 * DAY });
  assert.deepEqual([third.kept, third.removed], [2, 1]);
  assert.deepEqual(listBackups(dir), ['slopify-2027-01-17-0230.db.gz', 'slopify-2027-01-16-0230.db.gz']);

  // A night that fails leaves the old copies alone.
  fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'x');
  db.close();
  await assert.rejects(backupDatabase(db, dir, { keep: 1, now: t0 + 3 * DAY }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['slopify-2027-01-16-0230.db.gz', 'slopify-2027-01-17-0230.db.gz', 'unrelated.txt']);
});

test('the backup is one of the tasks, nightly', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const tasks = (await s.call('GET', '/tasks', { token })).body;
  const task = tasks.find((t: any) => t.id === 'backup');
  assert.deepEqual([task.schedule.mode, task.schedule.at, task.info], ['daily', '02:30', 'No backups yet']);
});
