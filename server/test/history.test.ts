import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { koitoListens } from '../src/user/historyformats.ts';
import { testServer } from './helpers.ts';

const HOUR = 3_600_000;

async function setup() {
  const s = await testServer();
  s.music.add('Band/LP/01 One.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'One', trackNo: 1 });
  s.music.add('Band/LP/02 Two.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'Two (Live)', trackNo: 2 });
  s.music.add('Band/LP/03 Duet.mp3', { artists: ['Band', 'Guest'], albumArtist: 'Band', album: 'LP', title: 'Duet', trackNo: 3 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const t0 = s.clock.now - 100 * HOUR;
  const track = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const send = (body: string | Buffer, type = 'application/octet-stream', as: string | null = token, url = '/api/v1/history/import') =>
    s.app.inject({ method: 'POST', url, payload: body, headers: { 'content-type': type, ...(as && { authorization: `Bearer ${as}` }) } });
  const get = async (p: string) => (await s.call('GET', p, { token })).body;
  const download = (format: string) => s.app.inject({ method: 'GET', url: `/api/v1/history/export?format=${format}`, headers: { authorization: `Bearer ${token}` } });
  /** A listen as ListenBrainz writes it. `at` in hours after t0. */
  const lb = (at: number, title: string, artist: string, album?: string) =>
    JSON.stringify({ listened_at: Math.floor((t0 + at * HOUR) / 1000), track_metadata: { track_name: title, artist_name: artist, ...(album && { release_name: album }) } });
  return { ...s, token, t0, track, send, get, download, lb };
}

/** A zip with its files deflated, as other programs write them. */
function deflatedZip(files: Record<string, string>) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const packed = zlib.deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(zlib.crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(zlib.crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), packed);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test('importing listens: songs in the library become plays, the rest wait; twice adds nothing', async () => {
  const s = await setup();
  const file = [
    s.lb(1, 'One', 'Band', 'LP'),
    s.lb(2, 'one', 'BAND'),
    s.lb(3, 'Two', 'Band'), // "(Live)" in the library's title is not held against it
    s.lb(4, 'Duet', 'Band feat. Guest'),
    s.lb(5, 'Duet', 'Band, Guest'),
    s.lb(6, 'Elsewhere', 'Stranger', 'Far Away'),
    s.lb(7, 'Elsewhere', 'Stranger', 'Far Away'),
    s.lb(1, 'One', 'Band'), // the same listen again
    'this is not json',
    JSON.stringify({ listened_at: 12, track_metadata: { artist_name: 'No Title' } }),
    JSON.stringify({ listened_at: Math.floor(s.clock.now / 1000) + 10 * 86_400, track_metadata: { track_name: 'One', artist_name: 'Band' } }), // in the future
    '',
  ].join('\r\n');
  const res = await s.send(file, 'application/x-ndjson');
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { records: 11, imported: 7, unmatched: 2, duplicates: 1, invalid: 3 });

  const plays = await s.get('/history?limit=50');
  assert.deepEqual(plays.map((p: any) => p.track.title).sort(), ['Duet', 'Duet', 'One', 'One', 'Two (Live)']);
  assert.equal(plays.find((p: any) => p.track.title === 'Two (Live)').at, Math.floor((s.t0 + 3 * HOUR) / 1000) * 1000);

  assert.deepEqual((await s.send(file)).json(), { records: 11, imported: 0, unmatched: 0, duplicates: 8, invalid: 3 });

  const waiting = await s.get('/history/unmatched');
  assert.deepEqual([waiting.total, waiting.listens], [1, 2]);
  assert.deepEqual([waiting.items[0].title, waiting.items[0].artist, waiting.items[0].album, waiting.items[0].listens], ['Elsewhere', 'Stranger', 'Far Away', 2]);

  // The song arrives: after the next scan its listens are plays.
  s.music.add('Stranger/Far Away/01 Elsewhere.mp3', { artists: ['Stranger'], album: 'Far Away', title: 'Elsewhere' });
  await s.services.scanner.scan();
  assert.equal(s.services.history.reconcile(), 2);
  assert.equal((await s.get('/history/unmatched')).total, 0);
  assert.equal((await s.get('/history?limit=50')).length, 7);
  // And importing the file yet again still adds nothing.
  assert.equal((await s.send(file)).json().imported, 0);
});

test('a file is only taken by the import, from someone signed in, and has to hold listens', async () => {
  const s = await setup();
  assert.equal((await s.send(s.lb(1, 'One', 'Band'), 'application/octet-stream', null)).statusCode, 401);
  assert.equal((await s.send('{"name":"x"}', 'application/octet-stream', s.token, '/api/v1/playlists')).statusCode, 415);
  assert.equal((await s.send('{}', 'application/json')).statusCode, 415);
  const empty = await s.send('\n\n');
  assert.deepEqual([empty.statusCode, empty.json().error], [400, 'bad_request']);
  assert.equal((await s.send(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(200)]), 'application/zip')).statusCode, 400);
  assert.equal((await s.send(deflatedZip({ 'user.json': '{}', 'feedback.jsonl': '{}' }), 'application/zip')).statusCode, 400);
  // Nothing uploaded is left lying about.
  const fs = await import('node:fs');
  const path = await import('node:path');
  assert.deepEqual(fs.readdirSync(path.join(s.services.config.cacheDir, 'uploads')), []);
});

test('unmatched listens are matched by hand: one song, or a whole album or artist', async () => {
  const s = await setup();
  await s.send([
    s.lb(1, 'Uno', 'La Banda', 'El LP'), s.lb(2, 'Uno', 'La Banda', 'El LP'),
    s.lb(3, 'One', 'The Bnad', 'Long Player'), s.lb(4, 'Two', 'The Bnad', 'Long Player'), s.lb(5, 'Bonus', 'The Bnad', 'Long Player'),
    s.lb(6, 'Duet', 'Bnd', 'Other'), s.lb(7, 'Nope', 'Bnd', 'Other'),
  ].join('\n'));
  const key = (title: string, list: any) => list.items.find((i: any) => i.title === title).key;
  let waiting = await s.get('/history/unmatched');
  assert.equal(waiting.listens, 7);

  const match = (body: object) => s.call('POST', '/history/unmatched/match', { token: s.token, body });
  assert.equal((await match({ key: key('Uno', waiting), trackId: 'nope' })).status, 404);
  assert.equal((await match({ key: 'nope', trackId: s.track('One') })).status, 404);
  assert.deepEqual((await match({ key: key('Uno', waiting), trackId: s.track('One') })).body, { matched: 2 });

  const album = s.services.db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'LP'")!.id;
  const collection = (body: object) => s.call('POST', '/history/unmatched/match-collection', { token: s.token, body });
  assert.deepEqual((await collection({ kind: 'album', targetId: album, sourceName: 'Long Player', sourceArtist: 'The Bnad' })).body, { matched: 2, remaining: 1 });
  assert.equal((await collection({ kind: 'album', targetId: album, sourceName: 'No Such' })).status, 404);
  const artist = s.services.db.get<{ id: string }>("SELECT id FROM artists WHERE name = 'Band'")!.id;
  assert.deepEqual((await collection({ kind: 'artist', targetId: artist, sourceName: 'bnd' })).body, { matched: 1, remaining: 1 });

  waiting = await s.get('/history/unmatched');
  assert.deepEqual(waiting.items.map((i: any) => i.title).sort(), ['Bonus', 'Nope']);
  const plays = await s.get('/history?limit=50');
  assert.deepEqual(plays.map((p: any) => p.track.title).sort(), ['Duet', 'One', 'One', 'One', 'Two (Live)']);
});

test('the history goes out whole, in three formats, and comes back in the same', async () => {
  const s = await setup();
  const original = [s.lb(-801, 'One', 'Band'), s.lb(-800, 'Duet', 'Band'), s.lb(1, 'Elsewhere', 'Stranger {"}', 'Far "Away"'), s.lb(2, 'Elsewhere', 'Stranger {"}', 'Far "Away"')];
  // 800 hours apart is another month: the zip has two files.
  const first = await s.send(original.join('\n'));
  assert.equal(first.json().imported, 4, first.body);

  const jsonl = await s.download('listenbrainz');
  assert.match(String(jsonl.headers['content-disposition']), /slopify-listens\.jsonl/);
  const listens = jsonl.body.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(listens.map((l) => [l.track_metadata.track_name, l.track_metadata.artist_name, l.track_metadata.release_name]), [
    ['One', 'Band', 'LP'], ['Duet', 'Band, Guest', 'LP'], ['Elsewhere', 'Stranger {"}', 'Far "Away"'], ['Elsewhere', 'Stranger {"}', 'Far "Away"'],
  ]);
  assert.equal(listens[0].listened_at, Math.floor((s.t0 - 801 * HOUR) / 1000));
  assert.equal(listens[0].track_metadata.additional_info.submission_client, 'listenbrainz-import');

  const zip = await s.download('listenbrainz-zip');
  const koito = await s.download('koito');
  const doc = koito.json();
  assert.deepEqual([doc.version, doc.user, doc.listens.length], ['1', 'admin', 4]);
  assert.deepEqual(doc.listens[1].artists.map((a: any) => [a.aliases[0].alias, a.is_primary]), [['Band', true], ['Guest', false]]);
  assert.equal(doc.listens[2].album.aliases[0].alias, 'Far "Away"');

  // Each of them, into an emptied account, gives the same history.
  for (const [body, type] of [[jsonl.rawPayload, 'application/x-ndjson'], [zip.rawPayload, 'application/zip'], [koito.rawPayload, 'application/vnd.koito+json'], [koito.rawPayload, 'application/octet-stream']] as const) {
    assert.deepEqual((await s.call('DELETE', '/history', { token: s.token })).body, { plays: 2, unmatched: 2 });
    assert.deepEqual((await s.get('/history?limit=50')).length, 0);
    const res = await s.send(body, type);
    assert.deepEqual(res.json(), { records: 4, imported: 4, unmatched: 2, duplicates: 0, invalid: 0 }, type);
    assert.equal((await s.download('listenbrainz')).body, jsonl.body);
  }

  // A zip as ListenBrainz makes it: deflated, with other files beside the listens.
  await s.call('DELETE', '/history', { token: s.token });
  const theirs = deflatedZip({ 'user.json': '{"user_name":"x"}', 'listens/2024/1.jsonl': `${original[0]}\n${original[1]}\n`, 'listens/2024/02.jsonl': `${original[2]}\n`, 'feedback.jsonl': '{"x":1}\n' });
  assert.deepEqual((await s.send(theirs, 'application/zip')).json(), { records: 3, imported: 3, unmatched: 1, duplicates: 0, invalid: 0 });
});

test('a large JSON document is read a listen at a time, wherever the pieces are cut', async () => {
  const doc = JSON.stringify({
    version: '1', user: 'x', listens_note: { listens: [{ no: 1 }] }, other: [{ no: 2 }],
    listens: [{ a: '}]{[" \\" \\\\', nested: { deep: [{ x: 1 }, [2]] } }, { b: 'é😀' }, {}],
    after: [{ no: 3 }],
  });
  const bytes = Buffer.from(doc);
  for (const size of [1, 2, 3, 7, 4096]) {
    const chunks = async function* () {
      for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
    };
    const seen: unknown[] = [];
    for await (const listen of koitoListens(chunks())) seen.push(listen);
    assert.deepEqual(seen, [{ a: '}]{[" \\" \\\\', nested: { deep: [{ x: 1 }, [2]] } }, { b: 'é😀' }, {}], `in pieces of ${size}`);
  }
});
