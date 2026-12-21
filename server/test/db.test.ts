import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listMigrations, openDb } from '../src/core/db.ts';

test('a fresh database gets every migration', () => {
  const db = openDb(':memory:');
  assert.equal(db.version, listMigrations().length);
  assert.ok(db.get("SELECT 1 FROM sqlite_master WHERE name = 'users'"));
});

test('a failing migration leaves nothing behind', () => {
  const steps = [
    { name: '001_a.sql', sql: 'CREATE TABLE a (x INTEGER);' },
    { name: '002_b.sql', sql: 'CREATE TABLE b (x INTEGER); CREATE TABLE a (x INTEGER);' },
  ];
  assert.throws(() => openDb(':memory:', steps));
  const db = openDb(':memory:', steps.slice(0, 1));
  assert.equal(db.version, 1);
  assert.equal(db.get("SELECT 1 FROM sqlite_master WHERE name = 'b'"), undefined);
});

test('a transaction that throws is rolled back', () => {
  const db = openDb(':memory:', [{ name: '001_a.sql', sql: 'CREATE TABLE a (x INTEGER);' }]);
  assert.throws(() =>
    db.transaction(() => {
      db.run('INSERT INTO a VALUES (1)');
      throw new Error('stop');
    }),
  );
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM a')!.n, 0);
});

test('a database from a newer version is refused', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-')), 'test.db');
  const db = openDb(file, []);
  db.raw.exec('PRAGMA user_version = 5');
  db.close();
  assert.throws(() => openDb(file, []), /newer Slopify/);
});

test('a transaction inside a transaction is undone by itself', () => {
  const db = openDb(':memory:');
  db.raw.exec('CREATE TABLE t (n INTEGER)');
  db.transaction(() => {
    db.run('INSERT INTO t VALUES (1)');
    assert.throws(() =>
      db.transaction(() => {
        db.run('INSERT INTO t VALUES (2)');
        throw new Error('inner');
      }));
    db.transaction(() => db.run('INSERT INTO t VALUES (3)'));
  });
  assert.deepEqual(db.all<{ n: number }>('SELECT n FROM t ORDER BY n').map((r) => r.n), [1, 3]);
  assert.throws(() =>
    db.transaction(() => {
      db.transaction(() => db.run('INSERT INTO t VALUES (4)'));
      throw new Error('outer');
    }));
  assert.deepEqual(db.all<{ n: number }>('SELECT n FROM t ORDER BY n').map((r) => r.n), [1, 3]);
  db.transaction(() => db.run('INSERT INTO t VALUES (5)'));
  assert.equal(db.all('SELECT n FROM t').length, 3);
});
