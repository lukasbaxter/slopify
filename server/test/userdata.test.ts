import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG, testServer } from './helpers.ts';

/** Two accounts and a small scanned library. */
async function setup() {
  const s = await testServer();
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A'], album: 'One', title: 'Alpha', trackNo: 1 });
  s.music.add('A/One/02 Beta.mp3', { artists: ['A'], album: 'One', title: 'Beta', trackNo: 2 });
  s.music.add('B/Two/01 Gamma.mp3', { artists: ['B'], album: 'Two', title: 'Gamma', trackNo: 1 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const made = await s.call('POST', '/users', { token, body: { name: 'guest' } });
  const other = await s.login('guest', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: other, body: { password: 'guest-password-1' } });
  assert.ok(other, 'the second account is signed in');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const album = (name: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', name)!.id;
  const artist = (name: string) => db.get<{ id: string }>('SELECT id FROM artists WHERE name = ?', name)!.id;
  const as = (t: string) => async (method: string, path: string, body?: unknown) => s.call(method, path, { token: t, body });
  return { ...s, token, other, track, album, artist, me: as(token), them: as(other) };
}

const titles = (playlist: { items: { track: { title: string } }[] }) => playlist.items.map((i) => i.track.title);

test('liking songs: newest first, kept per account, liking twice keeps the first time', async () => {
  const s = await setup();
  const [alpha, beta] = [s.track('Alpha'), s.track('Beta')];
  assert.equal((await s.me('PUT', `/likes/tracks/${alpha}`, {})).status, 200);
  s.clock.now += 1000;
  await s.me('PUT', `/likes/tracks/${beta}`);
  const first = (await s.me('GET', '/likes/tracks/ids')).body[alpha];
  s.clock.now += 1000;
  await s.me('PUT', `/likes/tracks/${alpha}`, {});
  const ids = (await s.me('GET', '/likes/tracks/ids')).body;
  assert.equal(ids[alpha], first);
  assert.deepEqual(Object.keys(ids).sort(), [alpha, beta].sort());

  const list = (await s.me('GET', '/likes/tracks')).body;
  assert.equal(list.total, 2);
  assert.deepEqual(list.items.map((i: { track: { title: string } }) => i.track.title), ['Beta', 'Alpha']);
  assert.deepEqual((await s.me('GET', '/likes/tracks?limit=1&offset=1')).body.items.map((i: { track: { title: string } }) => i.track.title), ['Alpha']);

  assert.deepEqual((await s.them('GET', '/likes/tracks/ids')).body, {});
  assert.equal((await s.me('PUT', '/likes/tracks/nope', {})).status, 404);

  await s.me('DELETE', `/likes/tracks/${alpha}`);
  assert.deepEqual(Object.keys((await s.me('GET', '/likes/tracks/ids')).body), [beta]);
  // Taking back a like that is not there is fine.
  assert.equal((await s.me('DELETE', `/likes/tracks/${alpha}`)).status, 200);
});

test('a like made offline keeps the time it was made', async () => {
  const s = await setup();
  await s.me('PUT', `/likes/tracks/${s.track('Alpha')}`, { at: 1_700_000_000_000 });
  assert.equal((await s.me('GET', '/likes/tracks/ids')).body[s.track('Alpha')], 1_700_000_000_000);
});

test('saved albums and followed artists', async () => {
  const s = await setup();
  await s.me('PUT', `/likes/albums/${s.album('One')}`, {});
  s.clock.now += 1000;
  await s.me('PUT', `/likes/albums/${s.album('Two')}`, {});
  await s.me('PUT', `/likes/artists/${s.artist('B')}`, {});
  assert.deepEqual((await s.me('GET', '/likes/albums')).body.map((r: { album: { title: string } }) => r.album.title), ['Two', 'One']);
  assert.deepEqual((await s.me('GET', '/likes/artists')).body.map((r: { artist: { name: string } }) => r.artist.name), ['B']);
  // An album id is not a track or an artist.
  assert.equal((await s.me('PUT', `/likes/artists/${s.album('One')}`, {})).status, 404);
  await s.me('DELETE', `/likes/albums/${s.album('Two')}`);
  await s.me('DELETE', `/likes/artists/${s.artist('B')}`);
  assert.equal((await s.me('GET', '/likes/albums')).body.length, 1);
  assert.deepEqual((await s.me('GET', '/likes/artists')).body, []);
  assert.deepEqual((await s.them('GET', '/likes/albums')).body, []);
});

test('a playlist: create, add, the same song twice, contains', async () => {
  const s = await setup();
  const [alpha, beta, gamma] = [s.track('Alpha'), s.track('Beta'), s.track('Gamma')];
  const made = await s.me('POST', '/playlists', { name: '  Road  ', trackIds: [alpha, 'not-a-song', beta] });
  assert.equal(made.status, 200);
  assert.deepEqual([made.body.name, made.body.trackCount, made.body.durationMs], ['Road', 2, 360_000]);
  const id = made.body.id;

  assert.deepEqual((await s.me('POST', `/playlists/${id}/contains`, { trackIds: [gamma, beta, beta] })).body, { ids: [beta] });
  assert.deepEqual((await s.me('POST', `/playlists/${id}/items`, { trackIds: [gamma, alpha] })).body, { added: 2 });
  const playlist = (await s.me('GET', `/playlists/${id}`)).body;
  assert.deepEqual(titles(playlist), ['Alpha', 'Beta', 'Gamma', 'Alpha']);
  assert.equal(new Set(playlist.items.map((i: { id: string }) => i.id)).size, 4);
  assert.equal(playlist.trackCount, 4);

  assert.equal((await s.me('POST', '/playlists', { name: '   ' })).status, 400);
  assert.equal((await s.me('POST', `/playlists/${id}/items`, { trackIds: [] })).status, 400);
});

test('moving and removing name the place itself, not a position', async () => {
  const s = await setup();
  const id = (await s.me('POST', '/playlists', { name: 'P', trackIds: [s.track('Alpha'), s.track('Beta'), s.track('Gamma'), s.track('Alpha')] })).body.id;
  const read = async () => (await s.me('GET', `/playlists/${id}`)).body;
  const items = (await read()).items as { id: string }[];

  await s.me('POST', `/playlists/${id}/items/${items[3]!.id}/move`, { to: 0 });
  assert.deepEqual(titles(await read()), ['Alpha', 'Alpha', 'Beta', 'Gamma']);
  await s.me('POST', `/playlists/${id}/items/${items[1]!.id}/move`, { to: 99 });
  assert.deepEqual(titles(await read()), ['Alpha', 'Alpha', 'Gamma', 'Beta']);
  // The second "Alpha" (the original first row), not whichever is at an index.
  assert.equal((await s.me('DELETE', `/playlists/${id}/items/${items[0]!.id}`)).status, 200);
  const after = await read();
  assert.deepEqual(titles(after), ['Alpha', 'Gamma', 'Beta']);
  assert.equal(after.items[0].id, items[3]!.id);
  assert.deepEqual(
    s.services.db.all<{ position: number }>('SELECT position FROM playlist_items WHERE playlist_id = ? ORDER BY position', id).map((r) => r.position),
    [0, 1, 2],
  );
  assert.equal((await s.me('DELETE', `/playlists/${id}/items/${items[0]!.id}`)).status, 404);
  assert.equal((await s.me('POST', `/playlists/${id}/items/nope/move`, { to: 0 })).status, 404);
});

test('playlists are listed most recently changed first; rename and delete', async () => {
  const s = await setup();
  const a = (await s.me('POST', '/playlists', { name: 'First' })).body.id;
  s.clock.now += 1000;
  const b = (await s.me('POST', '/playlists', { name: 'Second' })).body.id;
  const names = async () => (await s.me('GET', '/playlists')).body.map((p: { name: string }) => p.name);
  assert.deepEqual(await names(), ['Second', 'First']);
  s.clock.now += 1000;
  assert.equal((await s.me('PATCH', `/playlists/${a}`, { name: 'Renamed' })).body.name, 'Renamed');
  assert.deepEqual(await names(), ['Renamed', 'Second']);
  assert.equal((await s.me('DELETE', `/playlists/${b}`)).status, 200);
  assert.deepEqual(await names(), ['Renamed']);
  assert.equal(s.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM playlist_items WHERE playlist_id = ?', b)!.n, 0);
});

test("nobody else can see or change someone's playlist", async () => {
  const s = await setup();
  const id = (await s.me('POST', '/playlists', { name: 'Mine', trackIds: [s.track('Alpha')] })).body.id;
  const item = (await s.me('GET', `/playlists/${id}`)).body.items[0].id;
  assert.deepEqual((await s.them('GET', '/playlists')).body, []);
  for (const [method, path, body] of [
    ['GET', `/playlists/${id}`], ['PATCH', `/playlists/${id}`, { name: 'x' }], ['DELETE', `/playlists/${id}`],
    ['POST', `/playlists/${id}/items`, { trackIds: [s.track('Beta')] }], ['DELETE', `/playlists/${id}/items/${item}`],
    ['POST', `/playlists/${id}/items/${item}/move`, { to: 0 }], ['POST', `/playlists/${id}/contains`, { trackIds: ['x'] }],
  ] as const) {
    assert.equal((await s.them(method, path, body)).status, 404, `${method} ${path}`);
  }
  assert.deepEqual(titles((await s.me('GET', `/playlists/${id}`)).body), ['Alpha']);
});

test('a playlist picture is uploaded as the image itself', async () => {
  const s = await setup();
  const id = (await s.me('POST', '/playlists', { name: 'Pic' })).body.id;
  const put = (payload: Uint8Array | string, type: string, token = s.token) =>
    s.app.inject({ method: 'PUT', url: `/api/v1/playlists/${id}/cover`, headers: { authorization: `Bearer ${token}`, 'content-type': type }, payload: Buffer.from(payload) });
  assert.equal((await s.me('GET', `/playlists/${id}`)).body.art, null);
  const res = await put(PNG(7), 'image/png');
  assert.equal(res.statusCode, 200);
  const art = res.json().art;
  assert.match(art, /^[0-9a-f]{64}$/);
  assert.equal((await s.app.inject({ url: `/api/v1/art/${art}` })).statusCode, 200);
  assert.equal((await put('hello', 'image/png')).statusCode, 400);
  assert.equal((await put('{}', 'application/json')).statusCode, 415);
  assert.equal((await put(PNG(8), 'image/png', s.other)).statusCode, 404);
});

test('deleting an account removes its likes and playlists; a song that goes missing is hidden, not forgotten', async () => {
  const s = await setup();
  const alpha = s.track('Alpha');
  await s.them('PUT', `/likes/tracks/${alpha}`, {});
  await s.them('PUT', `/likes/tracks/${s.track('Gamma')}`, {});
  const id = (await s.them('POST', '/playlists', { name: 'Theirs', trackIds: [alpha, s.track('Gamma')] })).body.id;

  s.music.remove('A/One/01 Alpha.mp3');
  await s.services.scanner.scan();
  assert.equal((await s.them('GET', '/likes/tracks')).body.total, 1);
  assert.deepEqual(titles((await s.them('GET', `/playlists/${id}`)).body), ['Gamma']);
  assert.equal((await s.them('GET', `/playlists/${id}`)).body.trackCount, 1);
  // Still liked underneath: it comes back if the file does.
  assert.ok(alpha in (await s.them('GET', '/likes/tracks/ids')).body);

  const guest = s.services.db.get<{ id: string }>("SELECT id FROM users WHERE name = 'guest'")!.id;
  assert.equal((await s.me('DELETE', `/users/${guest}`)).status, 200);
  for (const table of ['track_likes', 'playlists', 'playlist_items']) {
    assert.equal(s.services.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n, 0, table);
  }
});
