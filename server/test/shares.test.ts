import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { testServer } from './helpers.ts';

const DAY = 86_400_000;
const PUBLIC = '/public/shares';

async function setup(config = {}) {
  const s = await testServer(config);
  for (const [i, title] of ['one', 'two', 'three'].entries()) {
    s.music.add(`Band/LP/0${i + 1} ${title}.mp3`, { artists: ['Band'], albumArtist: 'Band', album: 'LP', title, trackNo: i + 1 }, 5000 + i);
  }
  s.music.add('Band/Hi-Res/01 lossless.flac', { artists: ['Band'], albumArtist: 'Band', album: 'Hi-Res', title: 'lossless', trackNo: 1 }, 9000);
  s.music.add('Other/Secret/01 private.mp3', { artists: ['Other'], album: 'Secret', title: 'private' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const album = (title: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', title)!.id;
  const api = (method: string, p: string, body?: unknown, as = token) => s.call(method, p, { token: as, ...(body !== undefined && { body }) });
  const ok = async (method: string, p: string, body?: unknown, as = token) => {
    const res = await api(method, p, body, as);
    assert.equal(res.status, 200, `${method} ${p}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  /** A visitor: no sign-in, a cookie jar. */
  const jar: Record<string, string> = {};
  const visit = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await s.app.inject({
      method: method as 'GET', url: `/api/v1${p}`,
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      ...(body !== undefined && { payload: body as object }),
    });
    for (const c of [res.headers['set-cookie']].flat()) {
      if (typeof c === 'string') jar[c.split('=')[0]!] = c.split(';')[0]!.slice(c.indexOf('=') + 1);
    }
    return res;
  };
  const shareAlbum = (extra: object = {}) => ok('POST', '/shares', { kind: 'album', itemId: album('LP'), ...extra });
  return { ...s, token, track, album, api, ok, visit, jar, shareAlbum };
}

test('making a link: a song, an album, a playlist of one\'s own; with the account\'s defaults', async () => {
  const s = await setup({ publicUrl: 'https://music.example.org' });
  const share = await s.shareAlbum();
  assert.match(share.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(share.url, `https://music.example.org/share/${share.token}`);
  assert.deepEqual(
    [share.kind, share.title, share.subtitle, share.allowDownload, share.allowOriginal, share.hasPassword, share.maxPlays, share.playCount, share.owner.name],
    ['album', 'LP', 'Band', false, false, false, null, 0, 'admin'],
  );
  assert.equal(share.expiresAt, s.clock.now + 7 * DAY);

  await s.ok('PATCH', '/prefs', { shareDefaults: { expiryDays: 30, allowDownload: true } });
  const song = await s.ok('POST', '/shares', { kind: 'track', itemId: s.track('one'), description: ' listen to this ' });
  assert.deepEqual([song.expiresAt, song.allowDownload, song.description, song.subtitle], [s.clock.now + 30 * DAY, true, 'listen to this', 'Band']);

  const list = await s.ok('POST', '/playlists', { name: 'Mix', trackIds: [s.track('three'), s.track('one')] });
  assert.equal((await s.ok('POST', '/shares', { kind: 'playlist', itemId: list.id })).title, 'Mix');

  // Not: what does not exist, someone else's playlist, a link that never ends or ends in the past.
  assert.equal((await s.api('POST', '/shares', { kind: 'album', itemId: 'nope' })).status, 404);
  const sam = (await s.ok('POST', '/users', { name: 'sam', role: 'user' }));
  const samToken = await s.login('sam', sam.temporaryPassword);
  await s.api('POST', '/auth/password', { current: sam.temporaryPassword, password: 'sam-has-a-password' }, samToken);
  assert.equal((await s.api('POST', '/shares', { kind: 'playlist', itemId: list.id }, samToken)).status, 404);
  assert.equal((await s.api('POST', '/shares', { kind: 'album', itemId: s.album('LP'), expiresAt: s.clock.now - 1 })).status, 400);
  assert.equal((await s.api('POST', '/shares', { kind: 'album', itemId: s.album('LP'), expiresAt: s.clock.now + 400 * DAY })).status, 400);

  // One's own links; an admin sees and ends everyone's; another account does not.
  assert.equal((await s.ok('GET', '/shares')).length, 3);
  assert.deepEqual(await s.ok('GET', '/shares', undefined, samToken), []);
  assert.equal((await s.api('DELETE', `/shares/${share.id}`, undefined, samToken)).status, 404);
  assert.equal((await s.api('GET', '/admin/shares', undefined, samToken)).status, 403);
  assert.equal((await s.ok('GET', '/admin/shares?kind=track')).length, 1);
});

test('a visitor sees what is shared and nothing else, and every unusable link looks the same', async () => {
  const s = await setup();
  const share = await s.shareAlbum({ description: 'for you' });
  const res = await s.visit('GET', `${PUBLIC}/${share.token}`);
  assert.equal(res.statusCode, 200);
  const seen = res.json();
  assert.deepEqual(
    [seen.kind, seen.title, seen.subtitle, seen.description, seen.sharedBy, seen.allowDownload, seen.tracks.map((t: any) => t.title)],
    ['album', 'LP', 'Band', 'for you', 'admin', false, ['one', 'two', 'three']],
  );
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal((await s.ok('GET', '/shares'))[0].viewCount, 1);

  // A song that is not in the link cannot be reached through it.
  for (const p of ['lyrics', 'links', 'download']) {
    assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}/tracks/${s.track('private')}/${p}`)).statusCode, 404);
  }
  assert.equal((await s.visit('POST', `${PUBLIC}/${share.token}/tracks/${s.track('private')}/play`)).statusCode, 404);

  // The owner chose not to be named.
  await s.ok('PATCH', '/prefs', { shareDefaults: { showSharedBy: false } });
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}`)).json().sharedBy, null);

  // Unknown, ended, deleted, emptied: the same answer, to the letter.
  const unknown = (await s.visit('GET', `${PUBLIC}/${'x'.repeat(43)}`)).body;
  const ended = await s.shareAlbum({ expiresAt: s.clock.now + 1000 });
  const deleted = await s.shareAlbum();
  await s.ok('DELETE', `/shares/${deleted.id}`);
  const list = await s.ok('POST', '/playlists', { name: 'Empty soon', trackIds: [s.track('one')] });
  const emptied = await s.ok('POST', '/shares', { kind: 'playlist', itemId: list.id });
  await s.ok('DELETE', `/playlists/${list.id}`);
  s.clock.now += 2000;
  for (const t of [ended.token, deleted.token, emptied.token]) {
    const r = await s.visit('GET', `${PUBLIC}/${t}`);
    assert.deepEqual([r.statusCode, r.body], [404, unknown]);
  }
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}`)).statusCode, 200);
});

test('playing: a press counts once, the stream needs it, seeking does not count again, the limit holds', async () => {
  const s = await setup();
  const share = await s.shareAlbum({ maxPlays: 2 });
  const id = s.track('one');
  const base = `${PUBLIC}/${share.token}/tracks/${id}`;
  assert.equal((await s.visit('GET', `${base}/stream?play=made-up`)).statusCode, 404);

  const play = (await s.visit('POST', `${base}/play`)).json();
  assert.equal(play.original, null, 'an mp3 is sent as it is; there is no other "original"');
  const whole = await s.visit('GET', play.stream.replace('/api/v1', ''));
  assert.equal(whole.statusCode, 200);
  assert.equal(whole.rawPayload.length, 5000);
  assert.equal(whole.headers['content-type'], 'audio/mpeg');
  const part = await s.visit('GET', play.stream.replace('/api/v1', ''), undefined, { range: 'bytes=100-199' });
  assert.deepEqual([part.statusCode, part.rawPayload.length], [206, 100]);
  // A play is for one song.
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}/tracks/${s.track('two')}/stream?play=${play.stream.split('play=')[1]}`)).statusCode, 404);
  assert.equal((await s.ok('GET', '/shares'))[0].playCount, 1);

  // The second play is the last. It can still be listened to, though the link is now used up.
  const second = (await s.visit('POST', `${base}/play`)).json();
  assert.equal((await s.visit('POST', `${base}/play`)).statusCode, 404);
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}`)).statusCode, 404);
  assert.equal((await s.visit('GET', second.stream.replace('/api/v1', ''), undefined, { range: 'bytes=0-9' })).statusCode, 206);
  // Not for ever.
  s.clock.now += 5 * 3_600_000;
  assert.equal((await s.visit('GET', second.stream.replace('/api/v1', ''))).statusCode, 404);

  // The owner raises the limit: it works again.
  await s.ok('PATCH', `/shares/${share.id}`, { maxPlays: null });
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}`)).statusCode, 200);
});

test('a lossless song: the untouched file only when the link allows it', async () => {
  const s = await setup();
  const closed = await s.ok('POST', '/shares', { kind: 'track', itemId: s.track('lossless') });
  const base = (t: string) => `${PUBLIC}/${t}/tracks/${s.track('lossless')}`;
  assert.equal((await s.visit('POST', `${base(closed.token)}/play`)).json().original, null);

  const open = await s.ok('POST', '/shares', { kind: 'track', itemId: s.track('lossless'), allowOriginal: true });
  const play = (await s.visit('POST', `${base(open.token)}/play`)).json();
  assert.ok(play.original.endsWith('&original=1'));
  const file = await s.visit('GET', play.original.replace('/api/v1', ''));
  assert.deepEqual([file.statusCode, file.rawPayload.length, file.headers['content-type']], [200, 9000, 'audio/flac']);
});

test('a password: nothing without it, a few tries a minute, and changing it closes the link again', async () => {
  const s = await setup();
  const share = await s.shareAlbum({ password: 'open sesame' });
  assert.equal(share.hasPassword, true);
  const at = `${PUBLIC}/${share.token}`;
  const closed = await s.visit('GET', at);
  assert.deepEqual([closed.statusCode, closed.json().error], [401, 'password_required']);
  assert.equal((await s.visit('POST', `${at}/tracks/${s.track('one')}/play`)).statusCode, 401);
  assert.equal((await s.visit('POST', `${at}/unlock`, { password: 'wrong' })).json().error, 'wrong_password');

  const unlocked = await s.visit('POST', `${at}/unlock`, { password: 'open sesame' });
  assert.equal(unlocked.statusCode, 200);
  assert.match(String(unlocked.headers['set-cookie']), /^slps_[0-9a-f]{12}=[\w-]+; Path=\/; Max-Age=14400; HttpOnly; SameSite=Strict$/);
  assert.equal((await s.visit('GET', at)).statusCode, 200);
  // A cookie of the wrong length is just a wrong cookie.
  const name = Object.keys(s.jar)[0]!;
  const real = s.jar[name]!;
  s.jar[name] = 'short';
  assert.equal((await s.visit('GET', at)).statusCode, 401);
  s.jar[name] = real;

  await s.ok('PATCH', `/shares/${share.id}`, { password: 'another' });
  assert.equal((await s.visit('GET', at)).statusCode, 401);
  await s.ok('PATCH', `/shares/${share.id}`, { password: '' });
  assert.equal((await s.visit('GET', at)).statusCode, 200);
  assert.equal((await s.ok('GET', '/shares'))[0].hasPassword, false);

  // Guessing is slowed down.
  await s.ok('PATCH', `/shares/${share.id}`, { password: 'again' });
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await s.visit('POST', `${at}/unlock`, { password: `guess ${i}` })).statusCode;
  assert.equal(last, 429);
  s.clock.now += 61_000;
  assert.equal((await s.visit('POST', `${at}/unlock`, { password: 'again' })).statusCode, 200);
});

/** The files in a zip, read back from its directory at the end. */
function unzip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files: { name: string; data: Buffer; crcOk: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(dataAt, dataAt + size);
    files.push({ name, data, crcOk: zlib.crc32(data) === zip.readUInt32LE(at + 16) });
    at += 46 + nameLength;
  }
  return files;
}

test('downloads: only when allowed; a song as a file, an album as a zip that really unpacks', async (t) => {
  const s = await setup();
  const closed = await s.shareAlbum();
  assert.equal((await s.visit('GET', `${PUBLIC}/${closed.token}/download`)).statusCode, 403);
  assert.equal((await s.visit('GET', `${PUBLIC}/${closed.token}/tracks/${s.track('one')}/download`)).statusCode, 403);

  const share = await s.shareAlbum({ allowDownload: true });
  const one = await s.visit('GET', `${PUBLIC}/${share.token}/tracks/${s.track('two')}/download`);
  assert.equal(one.rawPayload.length, 5001);
  assert.match(String(one.headers['content-disposition']), /^attachment; filename="02 two\.mp3"/);

  const zip = await s.visit('GET', `${PUBLIC}/${share.token}/download`);
  assert.equal(zip.statusCode, 200);
  assert.match(String(zip.headers['content-disposition']), /filename="LP\.zip"/);
  const files = unzip(zip.rawPayload);
  assert.deepEqual(files.map((f) => [f.name, f.data.length, f.crcOk]), [['LP/01 one.mp3', 5000, true], ['LP/02 two.mp3', 5001, true], ['LP/03 three.mp3', 5002, true]]);
  assert.deepEqual(files[0]!.data, fs.readFileSync(path.join(s.music.dir, 'Band/LP/01 one.mp3')));

  // The system's own unzip agrees, where there is one.
  if (spawnSync('unzip', ['-v']).status === 0) {
    const file = path.join(fs.mkdtempSync(path.join(s.music.dir, '..', 'zip-')), 'a.zip');
    fs.writeFileSync(file, zip.rawPayload);
    assert.match(execFileSync('unzip', ['-t', file]).toString(), /No errors detected/);
  } else t.diagnostic('no unzip here; checked by reading the zip only');

  // Too large for one file.
  const tight = await setup({ shareMaxZipBytes: 12_000 });
  const big = await tight.shareAlbum({ allowDownload: true });
  assert.equal((await tight.visit('GET', `${PUBLIC}/${big.token}/download`)).statusCode, 413);
});

test('lyrics the server has, and where else to find a song', async () => {
  const s = await setup();
  const share = await s.shareAlbum();
  const at = `${PUBLIC}/${share.token}/tracks/${s.track('one')}`;
  assert.equal((await s.visit('GET', `${at}/lyrics`)).statusCode, 404);
  fs.writeFileSync(path.join(s.music.dir, 'Band/LP/01 one.lrc'), '[00:01.00]la la\n');
  assert.deepEqual((await s.visit('GET', `${at}/lyrics`)).json().lines, [{ startMs: 1000, text: 'la la' }]);
  const links = (await s.visit('GET', `${at}/links`)).json();
  assert.equal(links.spotify.track, 'https://open.spotify.com/search/Band%20one');
  assert.equal(links.appleMusic.album, 'https://music.apple.com/search?term=Band%20LP');
});

test('with sharing turned off, no link can be made and none works', async () => {
  const s = await setup();
  const share = await s.shareAlbum();
  (s.services.config as { sharing: boolean }).sharing = false;
  assert.equal((await s.visit('GET', `${PUBLIC}/${share.token}`)).statusCode, 404);
  assert.equal((await s.api('POST', '/shares', { kind: 'album', itemId: s.album('LP') })).status, 403);
});

test('a lossless song without "original" is sent as a compressed copy that can be seeked in', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg is not installed' }, async () => {
  const s = await testServer({}, { realTags: true });
  const file = path.join(s.music.dir, 'Signals/01 Tone.flac');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=6', '-metadata', 'title=Tone', '-metadata', 'artist=Sine', '-y', file]);
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = s.services.db.get<{ id: string }>('SELECT id FROM tracks')!.id;
  const share = (await s.call('POST', '/shares', { token, body: { kind: 'track', itemId: id } })).body;
  const play = (await s.app.inject({ method: 'POST', url: `/api/v1${PUBLIC}/${share.token}/tracks/${id}/play` })).json();
  assert.equal(play.original, null);
  const whole = await s.app.inject({ method: 'GET', url: play.stream });
  assert.deepEqual([whole.statusCode, whole.headers['content-type']], [200, 'audio/mp4']);
  assert.ok(whole.rawPayload.length > 20_000 && whole.rawPayload.length < fs.statSync(file).size * 4, String(whole.rawPayload.length));
  assert.equal(whole.rawPayload.subarray(4, 8).toString(), 'ftyp', 'an MP4 file');
  const part = await s.app.inject({ method: 'GET', url: play.stream, headers: { range: 'bytes=1000-1999' } });
  assert.deepEqual([part.statusCode, part.rawPayload.length], [206, 1000]);
  assert.deepEqual(part.rawPayload, whole.rawPayload.subarray(1000, 2000));
  await s.services.transcoder.idle();
});
