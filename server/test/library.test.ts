import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { searchQuery, sortKey } from '../src/core/match.ts';
import { readTags, splitArtists } from '../src/library/tags.ts';
import { JPEG, PNG, testServer } from './helpers.ts';

/** A server with a small library already scanned, signed in as the admin. */
async function withLibrary() {
  const s = await testServer();
  s.music.add('Pink Floyd/Animals/01 Pigs on the Wing.mp3', { artists: ['Pink Floyd'], album: 'Animals', title: 'Pigs on the Wing', trackNo: 1, year: 1977, genres: ['Rock'] });
  s.music.add('Pink Floyd/Animals/02 Dogs.mp3', { artists: ['Pink Floyd'], album: 'Animals', title: 'Dogs', trackNo: 2, year: 1977, genres: ['Rock', 'Progressive'] });
  s.music.add('Pink Floyd/The Wall/01 In the Flesh.mp3', { artists: ['Pink Floyd'], album: 'The Wall', title: 'In the Flesh?', trackNo: 1, year: 1979 });
  s.music.add('Björk/Debut/01 Human Behaviour.mp3', { artists: ['Björk'], album: 'Debut', title: 'Human Behaviour', trackNo: 1, year: 1993 });
  s.music.add('Various/Duets/01 Together.mp3', { artists: ['Björk', 'Pink Floyd'], albumArtist: 'Various Artists', album: 'Duets', title: 'Together' });
  const token = await s.login('admin', 'first-password');
  const scan = () => s.services.scanner.scan();
  const get = async (path: string) => (await s.call('GET', path, { token })).body;
  const idOf = (rel: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE path = ?', rel)?.id;
  const first = await scan();
  return { ...s, token, scan, get, idOf, first };
}

test('a scan fills the library', async () => {
  const s = await withLibrary();
  assert.deepEqual([s.first.files, s.first.added, s.first.note], [5, 5, null]);
  const lib = await s.get('/library');
  assert.deepEqual([lib.tracks, lib.albums, lib.artists], [5, 4, 3]);
  assert.equal(lib.durationMs, 5 * 180_000);
  assert.notEqual(lib.version, '0');
});

test('artists are listed A to Z ignoring "The", with counts', async () => {
  const s = await withLibrary();
  const { items, total } = await s.get('/artists');
  assert.equal(total, 3);
  assert.deepEqual(items.map((a: { name: string }) => a.name), ['Björk', 'Pink Floyd', 'Various Artists']);
  const floyd = items[1];
  assert.deepEqual([floyd.albumCount, floyd.trackCount], [2, 4]);
});

test('an artist page has their albums newest first, and what they appear on', async () => {
  const s = await withLibrary();
  const { items } = await s.get('/artists');
  const floyd = await s.get(`/artists/${items[1].id}`);
  assert.deepEqual(floyd.albums.map((a: { title: string }) => a.title), ['The Wall', 'Animals']);
  assert.deepEqual(floyd.appearsOn.map((a: { title: string }) => a.title), ['Duets']);
  const tracks = await s.get(`/artists/${items[1].id}/tracks`);
  assert.equal(tracks.total, 4);
});

test('an album has its tracks in order, with every credited artist', async () => {
  const s = await withLibrary();
  const albums = await s.get('/albums?sort=year');
  assert.deepEqual(albums.items.map((a: { title: string }) => a.title), ['Debut', 'The Wall', 'Animals', 'Duets']);
  const animals = await s.get(`/albums/${albums.items[2].id}`);
  assert.deepEqual(animals.tracks.map((t: { title: string }) => t.title), ['Pigs on the Wing', 'Dogs']);
  assert.deepEqual(animals.genres, ['Rock', 'Progressive']);
  assert.equal(animals.trackCount, 2);
  const duets = await s.get(`/albums/${albums.items[3].id}`);
  assert.deepEqual(duets.tracks[0].artists.map((a: { name: string }) => a.name), ['Björk', 'Pink Floyd']);
  assert.equal(duets.artist.name, 'Various Artists');
});

test('tracks by id come back in the order asked, unknown ids left out', async () => {
  const s = await withLibrary();
  const a = s.idOf('Pink Floyd/Animals/02 Dogs.mp3')!;
  const b = s.idOf('Björk/Debut/01 Human Behaviour.mp3')!;
  const got = await s.get(`/tracks?ids=${b},nope,${a}`);
  assert.deepEqual(got.map((t: { id: string }) => t.id), [b, a]);
  assert.equal((await s.get(`/tracks/${a}`)).format.bitrate, 320_000);
  assert.equal((await s.call('GET', '/tracks/nope', { token: s.token })).status, 404);
});

test('a second scan of an unchanged folder reads nothing', async () => {
  const s = await withLibrary();
  const before = s.music.reads;
  const again = await s.scan();
  assert.equal(s.music.reads, before);
  assert.deepEqual([again.added, again.changed, again.moved, again.removed], [0, 0, 0, 0]);
});

test('a retagged file keeps its id', async () => {
  const s = await withLibrary();
  const rel = 'Pink Floyd/Animals/02 Dogs.mp3';
  const id = s.idOf(rel);
  s.music.retag(rel, { title: 'Dogs (2018 Remix)' });
  const result = await s.scan();
  assert.deepEqual([result.changed, result.added], [1, 0]);
  assert.equal(s.idOf(rel), id);
  assert.equal((await s.get(`/tracks/${id}`)).title, 'Dogs (2018 Remix)');
});

test('a moved file keeps its id', async () => {
  const s = await withLibrary();
  const id = s.idOf('Björk/Debut/01 Human Behaviour.mp3');
  s.music.move('Björk/Debut/01 Human Behaviour.mp3', 'Sorted/B/Bjork - Human Behaviour.mp3');
  const result = await s.scan();
  assert.deepEqual([result.moved, result.added, result.removed], [1, 0, 0]);
  assert.equal(s.idOf('Sorted/B/Bjork - Human Behaviour.mp3'), id);
});

test('a file moved and retagged at once still keeps its id', async () => {
  const s = await withLibrary();
  const id = s.idOf('Pink Floyd/Animals/02 Dogs.mp3');
  s.music.move('Pink Floyd/Animals/02 Dogs.mp3', 'New/Dogs.mp3');
  s.music.retag('New/Dogs.mp3', { album: 'Animals (Remaster)' });
  const result = await s.scan();
  assert.deepEqual([result.moved, result.added, result.removed], [1, 0, 0]);
  assert.equal(s.idOf('New/Dogs.mp3'), id);
});

test('a deleted file disappears, and returns as itself if it comes back', async () => {
  const s = await withLibrary();
  const rel = 'Björk/Debut/01 Human Behaviour.mp3';
  const id = s.idOf(rel)!;
  s.music.remove(rel);
  const gone = await s.scan();
  assert.equal(gone.removed, 1);
  assert.equal((await s.call('GET', `/tracks/${id}`, { token: s.token })).status, 404);
  assert.equal((await s.get('/library')).albums, 3);
  assert.deepEqual((await s.get('/search?q=human')).tracks, []);

  s.music.add(rel, { artists: ['Björk'], album: 'Debut', title: 'Human Behaviour' });
  const back = await s.scan();
  assert.deepEqual([back.added, back.changed], [0, 1]);
  assert.equal((await s.get(`/tracks/${id}`)).title, 'Human Behaviour');
});

test('a folder that has mostly vanished is not treated as deleted songs', async () => {
  const s = await withLibrary();
  for (const rel of ['Pink Floyd/Animals/01 Pigs on the Wing.mp3', 'Pink Floyd/Animals/02 Dogs.mp3', 'Pink Floyd/The Wall/01 In the Flesh.mp3']) s.music.remove(rel);
  const result = await s.scan();
  assert.equal(result.removed, 0);
  assert.match(result.note!, /only 2 of 5/);
  assert.equal((await s.get('/library')).tracks, 5);
  assert.match((await s.get('/admin/scan')).last.note, /only 2 of 5/);
});

test('one unreadable file does not stop the scan', async () => {
  const s = await withLibrary();
  s.music.add('Broken/bad.mp3', new Error('not audio'));
  s.music.add('Broken/stub.mp3', { durationMs: 300 });
  s.music.add('Broken/fine.mp3', { title: 'Fine' });
  const result = await s.scan();
  assert.equal(result.added, 1);
  assert.ok(s.logs.some((l) => l.includes('bad.mp3') && l.includes('not audio')));
  assert.ok(s.logs.some((l) => l.includes('stub.mp3') && l.includes('under a second')));
});

test('scanning one folder leaves the rest alone', async () => {
  const s = await withLibrary();
  s.music.remove('Björk/Debut/01 Human Behaviour.mp3');
  s.music.add('Pink Floyd/Animals/03 Sheep.mp3', { artists: ['Pink Floyd'], album: 'Animals', title: 'Sheep' });
  const result = await s.services.scanner.scan({ only: ['Pink Floyd'] });
  assert.deepEqual([result.added, result.removed, result.files], [1, 0, 4]);
  assert.equal((await s.get('/library')).tracks, 6);
});

test('covers: the folder image wins, else the picture inside the file', async () => {
  const s = await testServer();
  s.music.file('A/One/Cover.JPG', JPEG(7));
  s.music.add('A/One/1.mp3', { artists: ['A'], picture: PNG(1) });
  s.music.add('A/Two/1.mp3', { artists: ['A'], picture: PNG(2) });
  s.music.add('A/Three/1.mp3', { artists: ['A'] });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const albums = (await s.call('GET', '/albums', { token })).body.items;
  const art = Object.fromEntries(albums.map((a: { title: string; art: string | null }) => [a.title, a.art]));
  assert.equal(art.Three, null);
  assert.notEqual(art.One, art.Two);

  // No token: pictures are public, addressed by their hash.
  const one = await s.app.inject({ url: `/api/v1/art/${art.One}` });
  assert.equal(one.statusCode, 200);
  assert.equal(one.headers['content-type'], 'image/jpeg');
  assert.match(String(one.headers['cache-control']), /immutable/);
  assert.deepEqual(new Uint8Array(one.rawPayload), JPEG(7));
  const two = await s.app.inject({ url: `/api/v1/art/${art.Two}` });
  assert.equal(two.headers['content-type'], 'image/png');
  assert.equal((await s.app.inject({ url: `/api/v1/art/${'0'.repeat(64)}` })).statusCode, 404);
  assert.equal((await s.app.inject({ url: '/api/v1/art/..%2F..%2Fetc' })).statusCode, 404);
});

test('search finds the start of words, ignores accents, and ranks all three kinds', async () => {
  const s = await withLibrary();
  const bjork = await s.get('/search?q=bjork');
  assert.deepEqual(bjork.artists.map((a: { name: string }) => a.name), ['Björk']);
  assert.equal(bjork.tracks.length, 2);
  const partial = await s.get('/search?q=pink%20anim');
  assert.deepEqual(partial.albums.map((a: { title: string }) => a.title), ['Animals']);
  assert.deepEqual((await s.get('/search?q=%22%20*')).tracks, []);
  assert.deepEqual((await s.get('/search?q=zzzz')).artists, []);
});

test('only admins start a scan; the answer comes at once', async () => {
  const s = await withLibrary();
  const made = await s.call('POST', '/users', { token: s.token, body: { name: 'sam' } });
  const sam = await s.login('sam', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: sam, body: { password: 'sams-own-password' } });
  assert.equal((await s.call('POST', '/admin/scan', { token: sam })).status, 403);
  assert.equal((await s.call('GET', '/library', { token: sam })).status, 200);

  s.music.add('New/song.mp3');
  // With no body at all: scan everything.
  const started = await s.call('POST', '/admin/scan', { token: s.token });
  assert.equal(started.status, 200);
  assert.equal(started.body.running, true);
  await s.services.scanner.scan(); // joins the running scan
  const after = await s.get('/admin/scan');
  assert.deepEqual([after.running, after.last.added], [false, 1]);
});

test('credits are split into artists', () => {
  assert.deepEqual(splitArtists(undefined, 'A feat. B'), ['A', 'B']);
  assert.deepEqual(splitArtists(undefined, 'A; B / C, D'), ['A', 'B', 'C', 'D']);
  assert.deepEqual(splitArtists(undefined, 'KAYTRANADA x Anderson .Paak'), ['KAYTRANADA', 'Anderson .Paak']);
  assert.deepEqual(splitArtists(undefined, 'salem x bones'), ['salem x bones']);
  assert.deepEqual(splitArtists(undefined, 'AC/DC'), ['AC/DC']);
  assert.deepEqual(splitArtists(['Tyler, The Creator', 'A'], 'ignored'), ['Tyler, The Creator', 'A']);
  assert.deepEqual(splitArtists([], undefined), ['Unknown Artist']);
});

test('names are folded the same way everywhere', () => {
  assert.equal(sortKey('  The  Fixture Band'), 'fixture band');
  assert.equal(searchQuery('AC/DC "live"'), '"AC"* "DC"* "live"*');
  assert.equal(searchQuery(' *" '), '');
});

test('a real file with no tags is named after itself and its folder', async () => {
  // A two-second silent WAV, written by hand: 44-byte header, 8 kHz, mono, 8-bit.
  const rate = 8000;
  const data = Buffer.alloc(rate * 2, 128);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate, 28); header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-wav-'));
  fs.mkdirSync(path.join(dir, 'Some Album'));
  const file = path.join(dir, 'Some Album', 'Quiet Song.wav');
  fs.writeFileSync(file, Buffer.concat([header, data]));

  const tags = await readTags(file);
  assert.equal(tags.title, 'Quiet Song');
  assert.equal(tags.album, 'Some Album');
  assert.deepEqual(tags.artists, ['Unknown Artist']);
  assert.equal(tags.durationMs, 2000);
  assert.deepEqual([tags.sampleRate, tags.channels, tags.bitDepth], [8000, 1, 8]);
});
