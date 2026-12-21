import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { testServer } from './helpers.ts';

async function setup(config = {}) {
  const s = await testServer(config);
  s.music.add('Band/LP/01 One.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'One', trackNo: 1 }, 4000);
  s.music.add('Band/LP/02 Two.flac', { artists: ['Band', 'Guest'], albumArtist: 'Band', album: 'LP', title: 'Two', trackNo: 2 }, 6000);
  s.music.add('Other/EP/01 Three.mp3', { artists: ['Other'], album: 'EP', title: 'Three', trackNo: 1 }, 3000);
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const album = (title: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', title)!.id;
  const get = (p: string, headers: Record<string, string> = {}) =>
    s.app.inject({ method: 'GET', url: `/api/v1${p}`, headers: { authorization: `Bearer ${token}`, ...headers } });
  const post = async (p: string, body?: unknown) => (await s.call('POST', p, { token, ...(body !== undefined && { body }) })).body;
  return { ...s, token, db, track, album, get, post };
}

/** The names and sizes of the files in a zip, from its directory. */
function zipNames(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const out: [string, number][] = [];
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const length = zip.readUInt16LE(at + 28);
    out.push([zip.subarray(at + 46, at + 46 + length).toString('utf8'), zip.readUInt32LE(at + 20)]);
    at += 46 + length;
  }
  return out;
}

test('an album for keeping on a device: its songs with versions, 304 while nothing changed', async () => {
  const s = await setup();
  assert.deepEqual((await s.get('/offline/status')).json(), { downloads: true, serverTime: s.clock.now });

  const first = await s.get(`/offline/album/${s.album('LP')}`);
  const doc = first.json();
  assert.deepEqual([doc.kind, doc.name, doc.items.map((i: any) => [i.track.title, i.fileSize, i.lyrics])], ['album', 'LP', [['One', 4000, false], ['Two', 6000, false]]]);
  assert.match(doc.version, /^[0-9a-f]{32}$/);
  assert.equal(first.headers.etag, `"${doc.version}"`);

  // Nothing changed: nothing is sent, whichever way the version is given back.
  for (const have of [`"${doc.version}"`, `W/"${doc.version}"`, doc.version, `"other", "${doc.version}"`]) {
    const again = await s.get(`/offline/album/${s.album('LP')}`, { 'if-none-match': have });
    assert.deepEqual([again.statusCode, again.body], [304, ''], have);
  }

  // Lyrics arrive for one song: its version changes, and the album's; the other song's does not.
  fs.writeFileSync(path.join(s.music.dir, 'Band/LP/01 One.lrc'), '[00:01.00]la\n');
  await s.get(`/tracks/${s.track('One')}/lyrics`);
  const after = (await s.get(`/offline/album/${s.album('LP')}`, { 'if-none-match': `"${doc.version}"` }));
  assert.equal(after.statusCode, 200);
  const changed = after.json();
  assert.notEqual(changed.version, doc.version);
  assert.notEqual(changed.items[0].version, doc.items[0].version);
  assert.equal(changed.items[0].lyrics, true);
  assert.equal(changed.items[1].version, doc.items[1].version);

  // One song by itself has the same version as in the album.
  const one = await s.get(`/offline/tracks/${s.track('One')}`);
  assert.equal(one.json().version, changed.items[0].version);
  assert.equal((await s.get(`/offline/tracks/${s.track('One')}`, { 'if-none-match': String(one.headers.etag) })).statusCode, 304);
  assert.equal((await s.get('/offline/tracks/nope')).statusCode, 404);
  assert.equal((await s.get('/offline/album/nope')).statusCode, 404);
});

test('a playlist for keeping: the order is part of its version; only one\'s own', async () => {
  const s = await setup();
  const list = await s.post('/playlists', { name: 'Mine', trackIds: [s.track('Three'), s.track('One')] });
  const doc = (await s.get(`/offline/playlist/${list.id}`)).json();
  assert.deepEqual(doc.items.map((i: any) => i.track.title), ['Three', 'One']);
  const full = (await s.call('GET', `/playlists/${list.id}`, { token: s.token })).body;
  await s.post(`/playlists/${list.id}/items/${full.items[1].id}/move`, { to: 0 });
  const moved = (await s.get(`/offline/playlist/${list.id}`)).json();
  assert.deepEqual(moved.items.map((i: any) => i.track.title), ['One', 'Three']);
  assert.notEqual(moved.version, doc.version);
  assert.equal(moved.items[0].version, doc.items[1].version);

  const sam = (await s.post('/users', { name: 'sam', role: 'user' }));
  const samToken = await s.login('sam', sam.temporaryPassword);
  await s.call('POST', '/auth/password', { token: samToken, body: { current: sam.temporaryPassword, password: 'sam-has-a-password' } });
  const theirs = await s.app.inject({ method: 'GET', url: `/api/v1/offline/playlist/${list.id}`, headers: { authorization: `Bearer ${samToken}` } });
  assert.equal(theirs.statusCode, 404);
});

test('plays made offline are handed in together, each answered by itself', async () => {
  const s = await setup();
  const at = s.clock.now - 3 * 3_600_000;
  const a = '6f1c2a4e-1111-4222-8333-444455556666';
  const b = '6f1c2a4e-1111-4222-8333-444455557777';
  const plays = [
    { trackId: s.track('One'), id: a, at, listenedMs: 3000, client: 'ios' },
    { trackId: s.track('Two'), id: b, at: at + 60_000 },
    { trackId: 'nope', at },
    { trackId: s.track('Three'), at, listenedMs: 99 * 3_600_000 },
    { trackId: s.track('One'), id: a, at },
  ];
  const res = await s.post('/plays/batch', { plays });
  assert.deepEqual(res.results, [
    { id: a, status: 'recorded' }, { id: b, status: 'recorded' },
    { status: 'rejected', reason: 'unknown_track' }, { status: 'rejected', reason: 'listened_longer_than_the_song' },
    { id: a, status: 'duplicate' },
  ]);
  // Sent again after a lost answer: nothing is counted twice.
  assert.deepEqual((await s.post('/plays/batch', { plays: plays.slice(0, 2) })).results.map((r: any) => r.status), ['duplicate', 'duplicate']);
  const history = (await s.call('GET', '/history', { token: s.token })).body;
  assert.deepEqual(history.map((h: any) => [h.track.title, h.at, h.client]), [['Two', at + 60_000, null], ['One', at, 'ios']]);
  assert.equal((await s.call('POST', '/plays/batch', { token: s.token, body: { plays: [] } })).status, 400);
});

test('an album or a playlist as a zip: the files as they are, in order, with a playlist file', async () => {
  const s = await setup();
  const zip = await s.get(`/albums/${s.album('LP')}/zip`);
  assert.equal(zip.statusCode, 200);
  assert.match(String(zip.headers['content-disposition']), /filename="LP\.zip"/);
  assert.deepEqual(zipNames(zip.rawPayload), [['LP/01 One.mp3', 4000], ['LP/02 Two.flac', 6000], ['LP/LP.m3u8', 84]]);
  const at = zip.rawPayload.indexOf('#EXTM3U');
  assert.equal(zip.rawPayload.subarray(at, at + 84).toString(), '#EXTM3U\n#EXTINF:180,Band - One\n01 One.mp3\n#EXTINF:180,Band, Guest - Two\n02 Two.flac\n');

  const list = await s.post('/playlists', { name: 'Road: Trip?', trackIds: [s.track('Three'), s.track('One'), s.track('Three')] });
  const listZip = await s.get(`/playlists/${list.id}/zip`);
  assert.deepEqual(zipNames(listZip.rawPayload).map(([name]) => name), [
    'Road- Trip-/01 Three.mp3', 'Road- Trip-/02 One.mp3', 'Road- Trip-/03 Three.mp3', 'Road- Trip-/Road- Trip-.m3u8',
  ]);
  // A browser cannot send a header with a download: a stream ticket in the address does.
  const ticket = (await s.post('/stream/ticket')).ticket;
  assert.equal((await s.app.inject({ method: 'GET', url: `/api/v1/playlists/${list.id}/zip?t=${ticket}` })).statusCode, 200);
  assert.equal((await s.app.inject({ method: 'GET', url: `/api/v1/playlists/${list.id}/zip` })).statusCode, 401);

  const empty = await s.post('/playlists', { name: 'Empty' });
  assert.equal((await s.get(`/playlists/${empty.id}/zip`)).statusCode, 404);
});

test('with downloads turned off nothing can be downloaded, and playing still works', async () => {
  const s = await setup({ downloads: false });
  assert.equal((await s.get('/offline/status')).json().downloads, false);
  for (const p of [`/albums/${s.album('LP')}/zip`, `/download/${s.track('One')}`]) {
    const res = await s.get(p);
    assert.deepEqual([res.statusCode, res.json().error], [403, 'downloads_off'], p);
  }
  assert.equal((await s.get(`/stream/${s.track('One')}`)).statusCode, 200);
});
