import assert from 'node:assert/strict';
import test from 'node:test';
import { importM3u, parseM3u } from '../src/user/m3u.ts';
import { testServer } from './helpers.ts';

const LIST = `\uFEFF#EXTM3U\r
#PLAYLIST:Road\r
#EXTINF:215,Band - One\r
/mnt/music/Band/LP/01 One.mp3\r
#EXTINF:200,Band - Two (Remastered)
D:\\Somewhere Else\\Two.mp3

file:///mnt/music/Other/EP/01%20Three.mp3
#EXTINF:100,Nobody - Missing
Nobody/Missing.mp3
Unlabelled/Gone.mp3
`;

async function setup() {
  const s = await testServer();
  s.music.add('Band/LP/01 One.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'One', trackNo: 1 });
  s.music.add('Band/LP/02 Two.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'Two', trackNo: 2 });
  s.music.add('Other/EP/01 Three.mp3', { artists: ['Other'], album: 'EP', title: 'Three', trackNo: 1 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const deps = { db: s.services.db, yourLibrary: s.services.yourLibrary, now: () => s.clock.now };
  const run = (text: string, options: Parameters<typeof importM3u>[3]) => importM3u(deps, 'admin', text, options);
  const titles = async (name: string) => {
    const lists = (await s.call('GET', '/playlists', { token })).body;
    const list = lists.find((l: any) => l.name === name);
    return list ? (await s.call('GET', `/playlists/${list.id}`, { token })).body.items.map((i: any) => i.track.title) : null;
  };
  return { ...s, token, run, titles };
}

test('a playlist file is read: names before files, file addresses, no songs for comments', () => {
  assert.deepEqual(parseM3u(LIST), [
    { file: '/mnt/music/Band/LP/01 One.mp3', label: 'Band - One' },
    { file: 'D:\\Somewhere Else\\Two.mp3', label: 'Band - Two (Remastered)' },
    { file: '/mnt/music/Other/EP/01 Three.mp3', label: null },
    { file: 'Nobody/Missing.mp3', label: 'Nobody - Missing' },
    { file: 'Unlabelled/Gone.mp3', label: null },
  ]);
});

test('a playlist file becomes a playlist; one of that name is never touched unless asked', async () => {
  const s = await setup();
  const dry = s.run(LIST, { name: 'Road', dryRun: true });
  assert.deepEqual([dry.outcome, dry.songs, dry.notFound], ['created', 3, ['Nobody - Missing (Nobody/Missing.mp3)', 'Unlabelled/Gone.mp3']]);
  assert.equal(await s.titles('Road'), null);

  assert.equal(s.run(LIST, { name: 'Road', folder: 'Trips / 2016' }).outcome, 'created');
  // Found by where the file is, by its names when the file is elsewhere, and from a file address.
  assert.deepEqual(await s.titles('Road'), ['One', 'Two', 'Three']);
  const library = (await s.call('GET', '/your-library', { token: s.token })).body.items;
  assert.deepEqual(
    [library[0].folder.name, library[0].items[0].folder.name, library[0].items[0].items[0].playlist.name],
    ['Trips', '2016', 'Road'],
  );

  // Again: left as it is. Someone may have changed it in the app since.
  const again = s.run('Band/LP/01 One.mp3\n', { name: 'road' });
  assert.deepEqual([again.outcome, await s.titles('Road')], ['left alone', ['One', 'Two', 'Three']]);

  // Replace: refused when a song would be lost, done when all are there; songs it had keep their date.
  const before = s.services.db.all<{ track_id: string; added_at: number }>('SELECT track_id, added_at FROM playlist_items');
  s.clock.now += 86_400_000;
  assert.equal(s.run(LIST, { name: 'Road', replace: true }).outcome, 'refused');
  assert.deepEqual(await s.titles('Road'), ['One', 'Two', 'Three']);
  assert.equal(s.run('Other/EP/01 Three.mp3\nBand/LP/01 One.mp3\n', { name: 'Road', replace: true }).outcome, 'replaced');
  assert.deepEqual(await s.titles('Road'), ['Three', 'One']);
  const after = s.services.db.all<{ track_id: string; added_at: number }>('SELECT track_id, added_at FROM playlist_items');
  for (const row of after) assert.equal(row.added_at, before.find((b) => b.track_id === row.track_id)!.added_at);
  assert.equal(s.run('Band/LP/01 One.mp3\n', { name: 'No such', replace: true }).outcome, 'refused');

  // Second playlist into the same folders: they are used, not made twice.
  s.run('Band/LP/02 Two.mp3\n', { name: 'Hills', folder: 'trips/2016' });
  const now = (await s.call('GET', '/your-library', { token: s.token })).body.items;
  assert.deepEqual(now.filter((e: any) => e.kind === 'folder').map((e: any) => e.folder.name), ['Trips']);
  assert.deepEqual(now[0].items[0].items.map((e: any) => e.playlist.name), ['Hills', 'Road']);

  assert.equal(s.run('Nobody/Missing.mp3\n', { name: 'Empty' }).outcome, 'refused');
  assert.throws(() => s.run(LIST, { name: 'Deep', folder: 'a/b/c/d/e/f' }), /5 levels/);
  assert.throws(() => importM3u({ db: s.services.db, yourLibrary: s.services.yourLibrary, now: () => 1 }, 'nobody', LIST, { name: 'x' }), /no account/);
});
