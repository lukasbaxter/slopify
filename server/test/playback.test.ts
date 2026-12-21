// Streaming, tested against real ffmpeg: the songs are sine tones made on
// the spot. Skipped where ffmpeg is not installed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseBuffer } from 'music-metadata';
import {
  masterPlaylist, parseVariant, syntheticPlaylist, variantName, withQuery,
} from '../src/playback/profiles.ts';
import { testServer } from './helpers.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const skip = hasFfmpeg ? false : 'ffmpeg is not installed';

/** Writes a sine tone with tags into the test music folder. */
function tone(dir: string, rel: string, seconds: number, rate = 44_100, tags: Record<string, string> = {}) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${rate}:duration=${seconds}`,
    ...Object.entries({ title: 'Tone', artist: 'Sine & Co', album: 'Signals', ...tags }).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]),
    '-y', file,
  ]);
  return file;
}

async function withSongs(overrides = {}) {
  const s = await testServer(overrides, { realTags: true });
  tone(s.music.dir, 'Signals/01 Tone.flac', 10, 44_100, { title: 'Töne: A/B' });
  tone(s.music.dir, 'Signals/02 Fast.flac', 9, 48_000, { title: 'Fast' });
  tone(s.music.dir, 'Signals/03 Lossy.mp3', 5, 44_100, { title: 'Lossy' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const ticket = (await s.call('POST', '/stream/ticket', { token })).body.ticket as string;
  const fetch = (url: string, headers: Record<string, string> = {}) =>
    s.app.inject({ url: `/api/v1${url}`, headers: { authorization: `Bearer ${token}`, ...headers } });
  return { ...s, token, ticket, id, fetch };
}

const extinf = (playlist: string) => [...playlist.matchAll(/^#EXTINF:([\d.]+),/gm)].map((m) => Number(m[1]));

test('variant names carry an optional gain', () => {
  assert.deepEqual(parseVariant('aac-320'), { profile: 'aac-320', gain: 0 });
  assert.deepEqual(parseVariant('aac-96g-5.2'), { profile: 'aac-96', gain: -5.2 });
  assert.deepEqual(parseVariant('alac'), { profile: 'alac', gain: 0 });
  assert.equal(parseVariant('aac-999'), null);
  assert.equal(parseVariant('aac-320g40'), null);
  assert.equal(parseVariant('../../etc'), null);
  assert.equal(variantName('aac-320', -5.2), 'aac-320g-5.2');
  assert.equal(variantName('aac-320', -5), 'aac-320g-5');
  assert.equal(variantName('aac-320', null), 'aac-320');
});

test('the master playlist climbs from the lowest quality to the one asked for', () => {
  const lines = (max: string) => masterPlaylist(max, null, 't=abc').split('\n').filter((l) => l.includes('index.m3u8'));
  assert.deepEqual(lines('aac-320'), ['aac-96/index.m3u8?t=abc&abr=1', 'aac-160/index.m3u8?t=abc&abr=1', 'aac-320/index.m3u8?t=abc&abr=1']);
  assert.deepEqual(lines('aac-96'), ['aac-96/index.m3u8?t=abc&abr=1']);
  assert.deepEqual(lines('alac'), ['alac/index.m3u8?t=abc&abr=1']);
  assert.match(masterPlaylist('aac-160', null, ''), /aac-160\/index\.m3u8\?abr=1/);
});

test('the playlist worked out in advance is complete and adds up', () => {
  const playlist = syntheticPlaylist(10_000, 44_100)!;
  assert.match(playlist, /#EXT-X-PLAYLIST-TYPE:VOD/);
  assert.match(playlist, /#EXT-X-ENDLIST/);
  const lengths = extinf(playlist);
  assert.equal(lengths.length, 3);
  assert.ok(Math.abs(lengths.reduce((a, b) => a + b, 0) - 10) < 0.001);
  // A sliver at the end is folded into the segment before it.
  assert.equal(extinf(syntheticPlaylist(8_100, 44_100)!).length, 2);
  assert.equal(syntheticPlaylist(0, 44_100), null);
  assert.match(withQuery(syntheticPlaylist(5_000, 44_100, 'alac')!, 't=x'), /URI="init\.mp4\?t=x"[\s\S]*s0000\.m4s\?t=x/);
});

test('a ticket opens media addresses and nothing else', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Fast');
  assert.equal((await s.app.inject({ url: `/api/v1/stream/${id}` })).statusCode, 401);
  assert.equal((await s.app.inject({ url: `/api/v1/stream/${id}?t=${s.ticket}` })).statusCode, 200);
  assert.equal((await s.app.inject({ url: `/api/v1/library?t=${s.ticket}` })).statusCode, 401);
  assert.equal((await s.app.inject({ method: 'POST', url: `/api/v1/stream/warm?t=${s.ticket}`, payload: { ids: [] } })).statusCode, 401);

  const forged = s.ticket.replace(/\.\d+\./, '.9999999999999.');
  assert.equal((await s.app.inject({ url: `/api/v1/stream/${id}?t=${forged}` })).statusCode, 401);

  s.clock.now += 25 * 3_600_000;
  assert.equal((await s.app.inject({ url: `/api/v1/stream/${id}?t=${s.ticket}` })).statusCode, 401);
});

test('a ticket stops working when its sign-in ends', { skip }, async () => {
  const s = await withSongs();
  await s.call('POST', '/auth/logout', { token: s.token });
  assert.equal((await s.app.inject({ url: `/api/v1/stream/${s.id('Fast')}?t=${s.ticket}` })).statusCode, 401);
});

test('the original file is served whole and in ranges', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Fast');
  const whole = await s.fetch(`/stream/${id}`);
  const size = whole.rawPayload.length;
  assert.equal(whole.statusCode, 200);
  assert.equal(whole.headers['content-type'], 'audio/flac');
  assert.equal(Number(whole.headers['content-length']), size);
  assert.equal(whole.rawPayload.subarray(0, 4).toString(), 'fLaC');

  const part = await s.fetch(`/stream/${id}`, { range: 'bytes=100-199' });
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers['content-range'], `bytes 100-199/${size}`);
  assert.deepEqual(part.rawPayload, whole.rawPayload.subarray(100, 200));

  const tail = await s.fetch(`/stream/${id}`, { range: 'bytes=-50' });
  assert.deepEqual(tail.rawPayload, whole.rawPayload.subarray(size - 50));
  // One past the end, as BluOS asks when it seeks: clamped, not refused.
  const clamped = await s.fetch(`/stream/${id}`, { range: `bytes=10-${size}` });
  assert.equal(clamped.headers['content-range'], `bytes 10-${size - 1}/${size}`);
  assert.equal((await s.fetch(`/stream/${id}`, { range: `bytes=${size}-` })).statusCode, 416);
  // ?chunk: an open-ended range is answered a piece at a time.
  const piece = await s.fetch(`/stream/${id}?chunk=16384`, { range: 'bytes=0-' });
  assert.equal(piece.headers['content-range'], `bytes 0-16383/${size}`);

  assert.equal((await s.fetch('/stream/nope')).statusCode, 404);
});

test('a song whose file has gone answers 404', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Lossy');
  fs.rmSync(path.join(s.music.dir, 'Signals/03 Lossy.mp3'));
  assert.equal((await s.fetch(`/stream/${id}`)).statusCode, 404);
  assert.equal((await s.fetch(`/stream/${id}/hls/master.m3u8`)).statusCode, 404);
});

for (const [title, profile] of [['Töne: A/B', 'aac-96'], ['Fast', 'aac-160'], ['Töne: A/B', 'alac'], ['Fast', 'alac']] as const) {
  test(`HLS ${profile} of "${title}": what ffmpeg writes is what was promised in advance`, { skip }, async () => {
    const s = await withSongs();
    const id = s.id(title);
    const first = await s.fetch(`/stream/${id}/hls/${profile}/index.m3u8?t=${s.ticket}`);
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['content-type'], 'application/vnd.apple.mpegurl');
    // Complete from the first answer, even if ffmpeg is still writing.
    assert.match(first.body, /#EXT-X-ENDLIST/);
    assert.ok(first.body.includes(`?t=${encodeURIComponent(s.ticket)}`));

    await s.services.transcoder.idle();
    const real = fs.readFileSync(path.join(s.services.transcoder.dirOf(id, profile), 'index.m3u8'), 'utf8');
    const track = s.services.db.get<{ duration_ms: number; sample_rate: number }>('SELECT duration_ms, sample_rate FROM tracks WHERE id = ?', id)!;
    const promised = extinf(syntheticPlaylist(track.duration_ms, track.sample_rate, profile)!);
    const written = extinf(real);
    assert.equal(written.length, promised.length, 'same number of segments');
    written.forEach((seconds, i) => assert.ok(Math.abs(seconds - promised[i]!) < 0.03, `segment ${i}: ${seconds} vs ${promised[i]}`));

    const ext = profile === 'alac' ? 'm4s' : 'ts';
    const segment = await s.fetch(`/stream/${id}/hls/${profile}/s0000.${ext}`);
    assert.equal(segment.statusCode, 200);
    assert.match(String(segment.headers['cache-control']), /immutable/);
    assert.ok(segment.rawPayload.length > 1000);
    if (profile === 'alac') assert.equal((await s.fetch(`/stream/${id}/hls/alac/init.mp4`)).statusCode, 200);
    assert.equal((await s.fetch(`/stream/${id}/hls/${profile}/s0099.${ext}`)).statusCode, 404);
    assert.equal((await s.fetch(`/stream/${id}/hls/${profile}/..%2Fdone`)).statusCode, 404);
  });
}

test('unknown qualities are refused', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Fast');
  assert.equal((await s.fetch(`/stream/${id}/hls/aac-999/index.m3u8`)).statusCode, 404);
  assert.equal((await s.fetch(`/stream/${id}/hls/aac-320g-3/index.m3u8`)).statusCode, 404);
  assert.equal((await s.fetch(`/stream/${id}/hls/master.m3u8?max=flac`)).statusCode, 400);
  assert.equal((await s.fetch(`/stream/${id}/whole/alac`)).statusCode, 404);
});

test('one quality as a single file for offline', { skip }, async () => {
  const s = await withSongs();
  const res = await s.fetch(`/stream/${s.id('Töne: A/B')}/whole/aac-160`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/mp4');
  const meta = await parseBuffer(res.rawPayload, { mimeType: 'audio/mp4' }, { duration: true });
  assert.ok(Math.abs((meta.format.duration ?? 0) - 10) < 0.1, `duration ${meta.format.duration}`);
  const part = await s.fetch(`/stream/${s.id('Töne: A/B')}/whole/aac-160`, { range: 'bytes=0-9' });
  assert.equal(part.statusCode, 206);
});

test('a live MP3 encode, from the start or from a position', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Töne: A/B');
  const all = await s.fetch(`/stream/${id}/mp3?bitrate=128000`);
  assert.equal(all.statusCode, 200);
  assert.equal(all.headers['content-type'], 'audio/mpeg');
  assert.equal(all.rawPayload[0], 0xff); // an MP3 frame, no ID3 header in front
  const later = await s.fetch(`/stream/${id}/mp3?bitrate=128000&startAt=8`);
  assert.ok(later.rawPayload.length < all.rawPayload.length / 3);

  // By file name: an MP3 is itself unless an encode is asked for; anything else as .mp3 is encoded.
  const lossy = s.id('Lossy');
  assert.equal((await s.fetch(`/stream/${lossy}/track.mp3`, { range: 'bytes=0-9' })).statusCode, 206);
  assert.equal((await s.fetch(`/stream/${lossy}/track.mp3?startAt=2`)).headers['accept-ranges'], 'none');
  assert.equal((await s.fetch(`/stream/${id}/track.mp3`)).headers['content-type'], 'audio/mpeg');
  assert.equal((await s.fetch(`/stream/${id}/track.flac`)).headers['content-type'], 'audio/flac');
  await s.services.transcoder.idle();
});

test('downloads: the original under a readable name, or converted', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Töne: A/B');
  const original = await s.fetch(`/download/${id}`);
  assert.equal(original.statusCode, 200);
  const disposition = String(original.headers['content-disposition']);
  assert.match(disposition, /^attachment; filename="Sine & Co - T_ne- A-B\.flac"/);
  assert.ok(disposition.includes(`filename*=UTF-8''${encodeURIComponent('Sine & Co - Töne- A-B.flac')}`));
  assert.equal(original.rawPayload.subarray(0, 4).toString(), 'fLaC');

  const mp3 = await s.fetch(`/download/${id}?format=mp3&name=mine`);
  assert.equal(mp3.headers['content-type'], 'audio/mpeg');
  assert.match(String(mp3.headers['content-disposition']), /filename="mine\.mp3"/);
  assert.ok(mp3.rawPayload.length > 10_000);
  // Ogg needs ffmpeg built with libvorbis. Without it: a clear failure, not an empty file.
  const ogg = await s.fetch(`/download/${id}?format=ogg`);
  if (ogg.statusCode === 200) assert.equal(ogg.rawPayload.subarray(0, 4).toString(), 'OggS');
  else assert.deepEqual([ogg.statusCode, ogg.json().error], [503, 'transcode_failed']);
  assert.equal((await s.fetch(`/download/${id}?format=wav`)).statusCode, 400);
});

test('songs coming up are prepared ahead, at the starting quality and the chosen one', { skip }, async () => {
  const s = await withSongs();
  const ids = [s.id('Fast'), s.id('Lossy')];
  await s.fetch(`/stream/${ids[0]}/hls/master.m3u8?max=aac-160`);
  const res = await s.call('POST', '/stream/warm', { token: s.token, body: { ids: [...ids, 'not-an-id'] } });
  assert.equal(res.status, 200);
  await s.services.transcoder.idle();
  for (const id of ids) for (const v of ['aac-96', 'aac-160']) assert.ok(s.services.transcoder.isDone(id, v), `${id} ${v}`);
  assert.equal(s.services.transcoder.isDone(ids[0]!, 'aac-320'), false);
});

test('the cache never stays over its limit: the least recently used goes first', { skip }, async () => {
  // Room for about one finished variant of a 10-second song.
  const s = await withSongs({ cacheMaxBytes: 300_000 });
  const t = s.services.transcoder;
  const [a, b] = [s.id('Töne: A/B'), s.id('Fast')];
  await s.fetch(`/stream/${a}/hls/aac-160/index.m3u8`);
  await t.idle();
  assert.ok(t.isDone(a, 'aac-160'));
  await s.fetch(`/stream/${b}/hls/aac-160/index.m3u8`);
  await t.idle();
  assert.ok(t.usage.bytes <= 300_000, `cache is ${t.usage.bytes} bytes`);
  assert.equal(t.isDone(a, 'aac-160'), false, 'the older one was removed');
  assert.ok(t.isDone(b, 'aac-160'));

  // A restart counts what is on disk, and clears a half-written leftover.
  fs.mkdirSync(t.dirOf(a, 'aac-96'), { recursive: true });
  fs.writeFileSync(path.join(t.dirOf(a, 'aac-96'), 's0000.ts'), 'half');
  const again = (await import('../src/services.ts')).createServices(s.services.config, { dbFile: ':memory:', log: () => {} });
  await again.transcoder.load();
  assert.equal(again.transcoder.usage.variants, 1);
  assert.equal(fs.existsSync(t.dirOf(a, 'aac-96')), false);
});
