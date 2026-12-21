import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG, testServer } from './helpers.ts';

async function setup() {
  const s = await testServer();
  const add = (folder: string, album: string, title: string, artists: string[], albumArtist: string) =>
    s.music.add(`${folder}/${album}/01 ${title}.mp3`, { artists, albumArtist, album, title });
  // As a real library has them: a folder per credit.
  add('Aaron Smith', 'Solo', 'Alone', ['Aaron Smith'], 'Aaron Smith');
  add('Aaron Smith & Indiblu', 'Give Me More', 'Give Me More', ['Aaron Smith & Indiblu'], 'Aaron Smith & Indiblu');
  add('Aaron Smith Feat. Tumi', 'Different', 'Different', ['Aaron Smith', 'Tumi'], 'Aaron Smith Feat. Tumi');
  add('A$AP Rocky, Imogen Heap, Clams Casino', 'I Smoked', 'I Smoked', ['A$AP Rocky', 'Imogen Heap', 'Clams Casino'], 'A$AP Rocky; Imogen Heap; Clams Casino');
  // Real groups, and someone whose name merely starts like another artist's.
  add('8Ball & MJG', 'On Top of the World', 'Intro', ['8Ball & MJG'], '8Ball & MJG');
  add('Tyler, The Creator', 'Igor', 'Earfquake', ['Tyler, The Creator'], 'Tyler, The Creator');
  add('Tyler', 'Debut', 'First', ['Tyler'], 'Tyler');
  add('Unknown & Friends', 'Party', 'Song', ['Unknown & Friends'], 'Unknown & Friends');
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const me = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });
  const artists = async () => (await me('GET', '/artists?limit=100')).body.items as { id: string; name: string; albumCount: number }[];
  const artist = async (name: string) => (await me('GET', `/artists/${(await artists()).find((a) => a.name === name)!.id}`)).body;
  return { ...s, token, me, add, artists, artist };
}

test('one artist, one page: a credit naming several people goes to its primary artist, real groups stay whole', async () => {
  const s = await setup();
  const names = (await s.artists()).map((a) => `${a.name} (${a.albumCount})`).sort();
  assert.deepEqual(names, [
    '8Ball & MJG (1)', 'A$AP Rocky (1)', 'Aaron Smith (3)', 'Clams Casino (0)', 'Imogen Heap (0)', 'Indiblu (0)', 'Tumi (0)',
    'Tyler (1)', 'Tyler, The Creator (1)', 'Unknown & Friends (1)',
  ]);
  // All three albums are Aaron Smith's, and the songs still say who else is on them.
  const aaron = await s.artist('Aaron Smith');
  assert.deepEqual(aaron.albums.map((a: any) => [a.title, a.artist.name]).sort(), [['Different', 'Aaron Smith'], ['Give Me More', 'Aaron Smith'], ['Solo', 'Aaron Smith']]);
  const tracks = (await s.me('GET', `/artists/${aaron.id}/tracks`)).body.items;
  assert.deepEqual(
    tracks.map((t: any) => [t.title, t.artists.map((a: any) => a.name), t.albumArtist.name]).sort(),
    [['Alone', ['Aaron Smith'], 'Aaron Smith'], ['Different', ['Aaron Smith', 'Tumi'], 'Aaron Smith'], ['Give Me More', ['Aaron Smith', 'Indiblu'], 'Aaron Smith']],
  );
  // A contributor has a page too, listing what they appear on.
  const indiblu = await s.artist('Indiblu');
  assert.deepEqual([indiblu.albums.length, indiblu.appearsOn.map((a: any) => a.title)], [0, ['Give Me More']]);
  assert.ok(s.logs.some((l) => /3 credit\(s\) naming several artists/.test(l)));
});

test('what was settled holds at every scan, and for songs that arrive later', async () => {
  const s = await setup();
  const before = JSON.stringify(await s.artists());
  await s.services.scanner.scan();
  assert.equal(JSON.stringify(await s.artists()), before);
  // A new single under the same combined credit: straight to the primary artist.
  s.add('Aaron Smith & Indiblu', 'Again', 'Again', ['Aaron Smith & Indiblu'], 'Aaron Smith & Indiblu');
  // Someone only now gets releases of their own: the old credit with them first is settled then.
  s.add('Unknown', 'Hello', 'Hello', ['Unknown'], 'Unknown');
  await s.services.scanner.scan();
  const aaron = await s.artist('Aaron Smith');
  assert.equal(aaron.albums.length, 4);
  const names = (await s.artists()).map((a) => a.name);
  assert.ok(!names.includes('Aaron Smith & Indiblu') && !names.includes('Unknown & Friends') && names.includes('Friends'));
  assert.equal((await s.artist('Unknown')).albums.length, 2);
});

test('tidying moves albums out of folders named after several people into the primary artist\'s folder', async () => {
  const s = await setup();
  const run = async () => {
    await s.me('POST', '/tasks/folders/run');
    await s.services.scheduler.idle();
    return (await s.me('GET', '/tasks')).body.find((t: any) => t.id === 'folders').lastRun.summary as string;
  };
  const at = (...p: string[]) => fs.existsSync(path.join(s.music.dir, ...p));
  // Something besides albums in one of the combined folders: it is not ours to throw away.
  fs.writeFileSync(path.join(s.music.dir, 'Aaron Smith Feat. Tumi', 'notes.txt'), 'x');

  // Only a report until told to move.
  assert.match(await run(), /^3 album folders would move/);
  assert.ok(at('Aaron Smith & Indiblu', 'Give Me More'));

  await s.me('PUT', '/tasks/folders/settings', { values: { move: true } });
  assert.equal(await run(), 'Moved 3 of 3 album folders, removed 2 emptied folders, 1 left alone (see the log)');
  assert.deepEqual(fs.readdirSync(path.join(s.music.dir, 'Aaron Smith')).sort(), ['Different', 'Give Me More', 'Solo']);
  // A$AP Rocky had no folder of his own: he has now.
  assert.ok(at('A$AP Rocky', 'I Smoked', '01 I Smoked.mp3') && !at('A$AP Rocky, Imogen Heap, Clams Casino') && !at('Aaron Smith & Indiblu'));
  assert.ok(at('Aaron Smith Feat. Tumi', 'notes.txt'));
  // Real groups and unsettled names are where they were.
  assert.ok(at('8Ball & MJG', 'On Top of the World') && at('Tyler, The Creator', 'Igor') && at('Unknown & Friends', 'Party'));

  // The library knows where everything went: a scan finds nothing new, gone or moved, and the songs play.
  const scan = await s.services.scanner.scan();
  assert.deepEqual([scan.added, scan.removed, scan.moved, scan.changed], [0, 0, 0, 0]);
  const aaron = await s.artist('Aaron Smith');
  assert.equal(aaron.albums.length, 3);
  assert.equal(await run(), "Every album is in its artist's folder");
});

test("an artist's picture goes into the folder named after them, never into a combined one", async () => {
  const s = await setup();
  const picture = Buffer.concat([Buffer.from(PNG()), Buffer.alloc(3000, 'x')]);
  await s.services.plugins.add({
    id: 'pics', name: 'Pics', description: '', version: '1', enabledByDefault: true,
    setup: () => ({ artistPicture: async () => picture }),
  });
  await s.me('PUT', '/tasks/pictures/settings', { values: { covers: false, backdrops: false } });
  await s.me('POST', '/tasks/pictures/run');
  await s.services.scheduler.idle();
  const has = (folder: string) => fs.existsSync(path.join(s.music.dir, folder, 'artist.png'));
  assert.deepEqual(
    ['Aaron Smith', 'Aaron Smith & Indiblu', 'Aaron Smith Feat. Tumi', '8Ball & MJG', 'Tyler, The Creator', 'A$AP Rocky, Imogen Heap, Clams Casino'].map(has),
    [true, false, false, true, true, false],
  );
  // A$AP Rocky has a picture all the same; it is kept by the server, having no folder of his own to go in.
  assert.ok((await s.artist('A$AP Rocky')).art);
});
