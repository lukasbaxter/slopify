import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { testServer } from './helpers.ts';

async function setup() {
  const s = await testServer();
  const add = (file: string, tags: Record<string, unknown>) => s.music.add(file, tags);
  const mahler = { albumArtist: 'Leonard Bernstein; Berliner Philharmoniker', artists: ['Leonard Bernstein', 'Berliner Philharmoniker'], album: 'Symphony No. 9', genres: ['Classical'], composers: ['Gustav Mahler'] };
  add('Leonard Bernstein; Berliner Philharmoniker/Symphony No. 9/01 Andante comodo.mp3', mahler);
  add('Leonard Bernstein; Berliner Philharmoniker/Symphony No. 9/02 Im Tempo.mp3', mahler);
  // A recital: no one composer wrote half of it. It stays with its performer.
  const recital = { albumArtist: 'Yo-Yo Ma', artists: ['Yo-Yo Ma'], album: 'Encores', genres: ['Classical'] };
  add('Yo-Yo Ma/Encores/01 Air.mp3', { ...recital, composers: ['Johann Sebastian Bach'] });
  add('Yo-Yo Ma/Encores/02 Minuet.mp3', { ...recital, composers: ['Luigi Boccherini'] });
  add('Yo-Yo Ma/Encores/03 Swan.mp3', { ...recital, composers: ['Camille Saint-Saëns'] });
  // Pop with a songwriter in the composer tag is not classical.
  add('Adele/25/01 Hello.mp3', { albumArtist: 'Adele', artists: ['Adele'], album: '25', genres: ['Pop'], composers: ['Greg Kurstin'] });
  // Classical crossover is not either.
  add('Il Divo/Ancora/01 Heroe.mp3', { albumArtist: 'Il Divo', artists: ['Il Divo'], album: 'Ancora', genres: ['Classical Crossover'], composers: ['Someone'] });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const me = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });
  const artists = async () => (await me('GET', '/artists?limit=100')).body.items as { id: string; name: string; albumCount: number }[];
  const artist = async (name: string) => (await me('GET', `/artists/${(await artists()).find((a) => a.name === name)!.id}`)).body;
  return { ...s, me, add, artists, artist, mahler };
}

test('a classical album is its composer\'s; the performers stay on its songs', async () => {
  const s = await setup();
  const withAlbums = (await s.artists()).filter((a) => a.albumCount).map((a) => a.name).sort();
  assert.deepEqual(withAlbums, ['Adele', 'Gustav Mahler', 'Il Divo', 'Yo-Yo Ma']);
  const mahler = await s.artist('Gustav Mahler');
  assert.deepEqual(mahler.albums.map((a: any) => [a.title, a.artist.name]), [['Symphony No. 9', 'Gustav Mahler']]);
  const album = (await s.me('GET', `/albums/${mahler.albums[0].id}`)).body;
  assert.deepEqual(album.tracks[0].artists.map((a: any) => a.name), ['Leonard Bernstein', 'Berliner Philharmoniker']);
  // The composer's page lists and counts the works, though the songs are credited to the performers.
  const works = (await s.me('GET', `/artists/${mahler.id}/tracks`)).body;
  assert.equal(works.total, album.tracks.length);
  assert.deepEqual(works.items.map((t: any) => t.id), album.tracks.map((t: any) => t.id));
  assert.equal(mahler.trackCount, album.tracks.length);
  // The conductor's page still leads to it.
  assert.deepEqual((await s.artist('Leonard Bernstein')).appearsOn.map((a: any) => a.title), ['Symphony No. 9']);
  assert.ok(s.logs.some((l) => /1 classical album\(s\) were filed under their composer/.test(l)));

  // It holds at the next scan, and a movement that arrives later joins the same album.
  s.add('Leonard Bernstein; Berliner Philharmoniker/Symphony No. 9/03 Rondo.mp3', s.mahler);
  const scan = await s.services.scanner.scan();
  assert.deepEqual([scan.added, scan.changed], [1, 0]);
  const again = await s.artist('Gustav Mahler');
  assert.deepEqual(again.albums.map((a: any) => [a.title, a.trackCount]), [['Symphony No. 9', 3]]);
  assert.equal((await s.artists()).filter((a) => a.albumCount).length, 4);
});

test('tidying moves a classical album into its composer\'s folder', async () => {
  const s = await setup();
  await s.me('PUT', '/tasks/folders/settings', { values: { move: true } });
  await s.me('POST', '/tasks/folders/run');
  await s.services.scheduler.idle();
  const at = (...p: string[]) => fs.existsSync(path.join(s.music.dir, ...p));
  assert.ok(at('Gustav Mahler', 'Symphony No. 9', '01 Andante comodo.mp3'));
  assert.ok(!at('Leonard Bernstein; Berliner Philharmoniker'));
  assert.ok(at('Yo-Yo Ma', 'Encores') && at('Adele', '25') && at('Il Divo', 'Ancora'));
  const scan = await s.services.scanner.scan();
  assert.deepEqual([scan.added, scan.removed, scan.moved, scan.changed], [0, 0, 0, 0]);
});

test('a library scanned before composers were read is read again, once', async () => {
  const s = await setup();
  s.services.db.run('UPDATE tracks SET tags_version = 1');
  const reads = s.music.reads;
  const scan = await s.services.scanner.scan();
  assert.equal(s.music.reads - reads, 7);
  assert.equal(scan.changed, 7);
  await s.services.scanner.scan();
  assert.equal(s.music.reads - reads, 7);
});
