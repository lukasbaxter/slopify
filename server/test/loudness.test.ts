import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openDb } from '../src/core/db.ts';
import { albumLoudness, gainDb, gainSql, parseEbur128 } from '../src/playback/loudness.ts';
import { testServer } from './helpers.ts';

const skip = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not installed';

test('the gain brings a song to -14 LUFS without ever clipping', () => {
  assert.equal(gainDb({ loudness: -8, peak: 0 }), -6); // a loud master is turned down
  assert.equal(gainDb({ loudness: -20, peak: -10 }), 6); // a quiet one up, peaks allowing
  assert.equal(gainDb({ loudness: -20, peak: -3 }), 2); // only as far as its peak goes
  assert.equal(gainDb({ loudness: -20, peak: 0 }), 0); // no room at all
  assert.equal(gainDb({ loudness: -20, peak: null }), 6);
  assert.equal(gainDb({ loudness: 10, peak: 0 }), -20); // cut limit
  assert.equal(gainDb({ loudness: -40, peak: -30 }), 12); // boost limit
  assert.equal(gainDb({ loudness: -65, peak: -60 }), 0); // silence is left alone
  assert.equal(gainDb({ loudness: -14.04, peak: -5 }), 0);
  assert.ok(Object.is(gainDb({ loudness: -14.04, peak: -5 }), 0), 'never -0');
  assert.equal(gainDb({ loudness: null, peak: null }), null);
  assert.equal(gainDb(null), null);
});

test('SQLite works out the same gain as the code', () => {
  const db = openDb(':memory:');
  for (const [loudness, peak] of [[-8, 0], [-20, -10], [-20, -3], [-20, 0], [-20, null], [10, 0], [-40, -30], [-65, -60], [-14.04, -5], [null, null], [-11.37, -0.42], [-17.83, -6.2]] as const) {
    const row = db.get<{ g: number | null }>(`SELECT ${gainSql('?1', '?2')} AS g`, loudness, peak)!;
    assert.equal(row.g, gainDb({ loudness, peak }), `loudness ${loudness}, peak ${peak}`);
  }
});

test("an album's loudness is its tracks' energy averaged by length", () => {
  // Two equally long tracks at -10 and -20: nearer the loud one.
  const album = albumLoudness([{ loudness: -10, peak: -1, durationMs: 1000 }, { loudness: -20, peak: -4, durationMs: 1000 }]);
  assert.equal(album.loudness, -12.6);
  assert.equal(album.peak, -1);
  // A long quiet track weighs more; silence and unmeasured tracks do not count.
  assert.equal(albumLoudness([{ loudness: -10, peak: 0, durationMs: 1000 }, { loudness: -20, peak: 0, durationMs: 9000 }, { loudness: -70, peak: -70, durationMs: 9000 }, { loudness: null, peak: null, durationMs: 9000 }]).loudness, -17.21);
  assert.deepEqual(albumLoudness([{ loudness: null, peak: null, durationMs: 1 }]), { loudness: null, peak: null });
});

test("ffmpeg's loudness summary is read", () => {
  const out = `[Parsed_ebur128_0 @ 0x1] t: 1.0 M: -12 S:-120 I: -99.0 LUFS\n[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -11.3 LUFS\n    Threshold: -21.3 LUFS\n\n  Loudness range:\n    LRA:         2.0 LU\n\n  True peak:\n    Peak:        0.4 dBFS\n`;
  assert.deepEqual(parseEbur128(out), { loudness: -11.3, peak: 0.4 });
  assert.deepEqual(parseEbur128('Summary:\n  I: -inf LUFS\n  Peak: -inf dBFS'), { loudness: -70, peak: -70 });
  assert.equal(parseEbur128('Invalid data found when processing input'), null);
});

function tone(dir: string, rel: string, volume: number, tags: Record<string, string>) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100:duration=6', '-af', `volume=${volume}`,
    ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), '-y', file,
  ]);
}

async function withSongs() {
  const s = await testServer({}, { realTags: true });
  tone(s.music.dir, 'Loud/01 Loud.flac', 4, { title: 'Loud', artist: 'T', album: 'Mixed' });
  tone(s.music.dir, 'Loud/02 Quiet.flac', 0.2, { title: 'Quiet', artist: 'T', album: 'Mixed' });
  fs.mkdirSync(path.join(s.music.dir, 'Broken'), { recursive: true });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const get = (url: string) => s.app.inject({ url: `/api/v1${url}`, headers: { authorization: `Bearer ${token}` } });
  return { ...s, token, id, get };
}

test('songs are measured, and every track then carries its gains', { skip }, async () => {
  const s = await withSongs();
  const before = (await s.call('GET', `/tracks/${s.id('Loud')}`, { token: s.token })).body;
  assert.deepEqual(before.gain, { track: null, album: null });

  await s.call('POST', '/tasks/loudness/run', { token: s.token });
  await s.services.scheduler.idle();
  const task = (await s.call('GET', '/tasks', { token: s.token })).body.find((t: { id: string }) => t.id === 'loudness');
  assert.deepEqual([task.lastRun.ok, task.lastRun.summary, task.info], [true, '2 measured', 'Every song is measured']);

  const loud = (await s.call('GET', `/tracks/${s.id('Loud')}`, { token: s.token })).body.gain;
  const quiet = (await s.call('GET', `/tracks/${s.id('Quiet')}`, { token: s.token })).body.gain;
  // The loud one is turned down; the quiet one up (it has the headroom). 26 dB apart as made.
  assert.ok(loud.track < -3, `loud ${loud.track}`);
  assert.ok(quiet.track > 3, `quiet ${quiet.track}`);
  assert.ok(Math.abs((quiet.track - loud.track) - 26) < 1.5 || quiet.track === 12, `${quiet.track} vs ${loud.track}`);
  // As an album both get the same gain, so their balance is kept.
  assert.equal(loud.album, quiet.album);
  assert.ok(loud.album < 0);
  assert.deepEqual(s.services.loudness.gains(s.id('Loud')), loud);
  // Nothing left to do next time.
  assert.deepEqual(s.services.loudness.pending(), []);
});

test('a stream can carry the gain, and only gains the server chose are made', { skip }, async () => {
  const s = await withSongs();
  const id = s.id('Loud');
  // Not measured yet: plays as it is, and is measured for next time.
  const first = await s.get(`/stream/${id}/hls/master.m3u8?max=aac-160&norm=track`);
  assert.match(first.body, /aac-160\/index\.m3u8/);
  for (let i = 0; i < 100 && !s.services.loudness.isMeasured(id); i++) await new Promise((r) => setTimeout(r, 50));
  const gain = s.services.loudness.gainFor(id, 'track')!;
  assert.ok(gain < 0);

  const master = (await s.get(`/stream/${id}/hls/master.m3u8?max=aac-160&norm=track`)).body;
  const variant = `aac-160g${gain.toFixed(1).replace(/\.0$/, '')}`;
  assert.ok(master.includes(`${variant}/index.m3u8`), master);
  assert.equal((await s.get(`/stream/${id}/hls/${variant}/index.m3u8`)).statusCode, 200);
  assert.equal((await s.get(`/stream/${id}/hls/aac-160g-1.3/index.m3u8`)).statusCode, 404);
  // Lossless is never changed.
  assert.match((await s.get(`/stream/${id}/hls/master.m3u8?max=alac&norm=track`)).body, /alac\/index\.m3u8/);
  await s.services.transcoder.idle();

  // The gain is really in the audio: the levelled stream measures near -14.
  const dir = s.services.transcoder.dirOf(id, variant);
  const out = spawnSync('ffmpeg', ['-v', 'info', '-i', path.join(dir, 'index.m3u8'), '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const measured = parseEbur128(out)!.loudness!;
  assert.ok(Math.abs(measured - -14) < 1, `levelled stream is at ${measured} LUFS`);

  // The one-file form with ?norm picks the same gain.
  const whole = await s.get(`/stream/${id}/whole/aac-160?norm=track`);
  assert.equal(whole.statusCode, 200);
  assert.ok(s.services.transcoder.isDone(id, variant));
});
