// Plugins that pick songs, read the library, answer a service of their own
// and show a task; and the command line that sets a plugin up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ArtistMixWanted, Host, NextWanted, Provides, SimilarWanted, WordsWanted } from '../src/plugins/api.ts';
import { openDb } from '../src/core/db.ts';
import { Plugins } from '../src/plugins/plugins.ts';
import { testServer } from './helpers.ts';

const phone = { id: 'phone-1', name: 'Phone', kind: 'phone', canPlay: true };
const soon = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** The library of reco.test.ts, and a plugin whose answers the test decides. */
async function setup(provides: (host: Host) => Provides, pickTimeouts = { nextSongs: 200, similarSongs: 200, songsForWords: 200, artistMix: 200 }) {
  let x = 11;
  const random = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const s = await testServer({}, { random, pickTimeouts });
  const add = (artist: string, album: string, titles: string[], genres: string[], artists = [artist]) =>
    titles.forEach((title, i) => s.music.add(`${artist}/${album}/${String(i + 1).padStart(2, '0')} ${title}.mp3`, { artists, albumArtist: artist, album, title, trackNo: i + 1, genres }));
  add('Band', 'LP', ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'], ['Rock']);
  add('Band', 'Extras', ['b1 (karaoke)'], ['Rock']);
  add('Friend', 'Hello', ['f1', 'f2', 'f3', 'f4'], ['Rock']);
  add('Rocker', 'Loud', ['r1', 'r2', 'r3', 'r4', 'r5'], ['Rock']);
  add('Jazzer', 'Smooth', ['j1', 'j2', 'j3', 'j4', 'j5', 'j6'], ['Jazz']);
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const artist = (name: string) => db.get<{ id: string }>('SELECT id FROM artists WHERE name = ?', name)!.id;
  const album = (title: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', title)!.id;
  const ok = async (method: string, p: string, body?: unknown) => {
    const res = await s.call(method, p, { token, ...(body !== undefined && { body }), headers: { 'x-device-id': phone.id } });
    assert.equal(res.status, 200, `${method} ${p}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  await ok('POST', '/session/report', { device: phone, entryId: null, positionMs: 0, playing: false });
  const me = db.get<{ id: string }>('SELECT id FROM users')!.id;
  await s.services.plugins.add({ id: 'picker', name: 'Picker', description: 'For the tests.', version: '1.0.0', enabledByDefault: true, setup: provides });
  const titles = (entries: any[]) => entries.map((e) => e.track.title);
  return { ...s, token, me, track, artist, album, ok, titles };
}

test('what plays next: the rules line songs up at once, and a plugin\'s picks take their place when they come', async () => {
  const asked: NextWanted[] = [];
  let answer: (w: NextWanted) => unknown = () => null;
  const s = await setup(() => ({ nextSongs: async (w) => (asked.push(w), answer(w) as string[]) }));
  answer = () => [s.track('j3'), 'no-such-song', s.track('j1'), s.track('b1 (karaoke)'), s.track('j1'), s.track('j5')];
  await s.ok('PUT', `/hidden/tracks/${s.track('j5')}`);

  let session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('b1')] } });
  // At once, without waiting for anyone: by the rules.
  assert.ok(session.upNext.length > 3 && session.upNext.every((e: any) => e.origin === 'autoplay'));
  assert.notDeepEqual(s.titles(session.upNext).slice(0, 2), ['j3', 'j1']);
  const before = session.upNext.length;
  await soon();
  session = await s.ok('GET', '/session');
  // The plugin's songs first, each once; never one that is hidden or not in the library. The rules' ones fill up behind.
  assert.deepEqual(s.titles(session.upNext).slice(0, 3), ['j3', 'j1', 'b1 (karaoke)']);
  assert.equal(s.titles(session.upNext).includes('j5'), false);
  assert.equal(session.upNext.length, before);
  assert.equal(session.current.track.title, 'b1');
  assert.ok(session.upNext.every((e: any) => e.origin === 'autoplay'));
  // What it was told: why, what to go on from, what not to pick, who is asking and on what.
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0]!.mode, asked[0]!.seeds, asked[0]!.listener, asked[0]!.device, asked[0]!.exclude], ['continue', [s.track('b1')], s.me, 'Phone', [s.track('b1')]]);
});

test('a plugin that is slow, fails or talks nonsense is never the listener\'s problem, and is left alone for a while', async () => {
  let answer: () => Promise<unknown> = async () => null;
  let asks = 0;
  const s = await setup(() => ({ nextSongs: async () => (asks++, answer() as Promise<string[]>) }), { nextSongs: 40, similarSongs: 40, songsForWords: 40, artistMix: 40 });
  const play = async () => {
    await s.ok('POST', '/session/report', { device: phone, entryId: null, positionMs: 0, playing: false });
    const session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('b1')] } });
    await soon(120);
    return [session, await s.ok('GET', '/session')];
  };
  // Slow: the rules' songs stay.
  answer = () => new Promise((resolve) => setTimeout(() => resolve([s.track('j1')]), 500));
  let [first, later] = await play();
  assert.deepEqual(s.titles(later.upNext), s.titles(first.upNext));
  assert.ok(first.upNext.length > 3);
  assert.ok(s.logs.some((l) => l.includes('picker: nextSongs: no answer in time')), s.logs.join('\n'));
  // Not asked again right away...
  answer = async () => [s.track('j1')];
  [first, later] = await play();
  assert.equal(asks, 1);
  assert.notEqual(s.titles(later.upNext)[0], 'j1');
  // ...but after half a minute it is.
  s.clock.now += 31_000;
  [first, later] = await play();
  assert.deepEqual([asks, s.titles(later.upNext)[0]], [2, 'j1']);
  // An error, and an answer that is not a list of songs: the rules again.
  for (const bad of [async () => { throw new Error('the service is down'); }, async () => ({ items: 'none' }), async () => [42, null]]) {
    s.clock.now += 31_000;
    answer = bad;
    [first, later] = await play();
    assert.deepEqual(s.titles(later.upNext), s.titles(first.upNext));
    assert.ok(first.upNext.length > 3);
  }
  assert.ok(s.logs.some((l) => l.includes('the service is down')));
});

test('smart shuffle and stations take a plugin\'s picks too', async () => {
  const asked: NextWanted[] = [];
  const s = await setup(() => ({ nextSongs: async (w) => (asked.push(w), w.mode === 'smart' ? ['j2', 'j4'].map(s.track) : ['j1', 'j2', 'j3', 'r1', 'r2'].map(s.track)) }));
  await s.ok('PATCH', '/prefs', { autoplay: false });
  await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.album('LP') } });
  let session = await s.ok('POST', '/session/shuffle', { shuffle: 'smart' });
  const mixedIn = (v: any) => v.upNext.filter((e: any) => e.origin === 'recommended').map((e: any) => e.track.title);
  assert.equal(mixedIn(session).length, 2);
  await soon();
  session = await s.ok('GET', '/session');
  assert.deepEqual(mixedIn(session), ['j2', 'j4']);
  assert.deepEqual(session.upNext.map((e: any) => e.origin), ['context', 'context', 'context', 'recommended', 'context', 'context', 'context', 'recommended', 'context']);
  assert.equal(asked.at(-1)!.mode, 'smart');
  await s.ok('POST', '/session/shuffle', { shuffle: 'off' });

  // A station asked for: the plugin's songs go around the station's own; it opens as always.
  const station = await s.ok('GET', `/radio/track/${s.track('b2')}`);
  const list = station.tracks.map((t: any) => t.title);
  assert.equal(list[0], 'b2');
  assert.deepEqual(list.filter((t: string) => /^[jr]/.test(t)).slice(0, 5).sort(), ['j1', 'j2', 'j3', 'r1', 'r2']);
  assert.deepEqual([asked.at(-1)!.mode, asked.at(-1)!.seeds], ['radio', [s.track('b2')]]);
  // The same for the day: kept, not asked again.
  const n = asked.length;
  assert.deepEqual((await s.ok('GET', `/radio/track/${s.track('b2')}`)).tracks.map((t: any) => t.title), list);
  assert.equal(asked.length, n);

  // A station started without looking at it first: the rules' at once, the plugin's after the song that plays.
  session = await s.ok('POST', '/session/play', { source: { kind: 'radio', seed: { kind: 'track', id: s.track('f1') } } });
  assert.equal(session.current.track.title, 'f1');
  await soon();
  session = await s.ok('GET', '/session');
  assert.equal(session.current.track.title, 'f1');
  assert.deepEqual(s.titles(session.upNext).filter((t: string) => /^[jr]/.test(t)).slice(0, 5).sort(), ['j1', 'j2', 'j3', 'r1', 'r2']);
  assert.ok(session.upNext.every((e: any) => e.origin === 'context'));
  assert.deepEqual(session.context.kind, 'radio');
  // And that is the station for the day.
  const queued = (await s.ok('GET', '/session/queue?limit=500')).items.map((e: any) => e.track.title);
  assert.deepEqual((await s.ok('GET', `/radio/track/${s.track('f1')}`)).tracks.map((t: any) => t.title), queued);
});

test('songs like a song, and songs that fit words: a plugin\'s when one answers', async () => {
  const similar: SimilarWanted[] = [];
  const words: WordsWanted[] = [];
  let on = true;
  const s = await setup(() => ({
    similarSongs: async (w) => (similar.push(w), on ? [s.track('j2'), s.track('j1'), w.songs[0]!] : null),
    songsForWords: async (w) => (words.push(w), on ? [s.track('j4'), s.track('j3')] : null),
  }));
  let like = await s.ok('GET', `/tracks/${s.track('b1')}/similar`);
  assert.deepEqual([like.by, like.tracks.map((t: any) => t.title)], ['picker', ['j2', 'j1']]);
  assert.deepEqual([similar[0]!.songs, similar[0]!.count, similar[0]!.listener], [[s.track('b1')], 25, s.me]);
  let fit = await s.ok('GET', `/described?q=${encodeURIComponent('  rainy sunday morning ')}&limit=1`);
  assert.deepEqual([fit.available, fit.by, fit.tracks.map((t: any) => t.title)], [true, 'picker', ['j4']]);
  assert.equal(words[0]!.words, 'rainy sunday morning');

  // It has nothing: the rules for "more like this" (the same artist and those that go with them); nothing for words.
  on = false;
  like = await s.ok('GET', `/tracks/${s.track('b1')}/similar?limit=5`);
  assert.equal(like.by, null);
  assert.equal(like.tracks.length, 5);
  assert.ok(like.tracks.every((t: any) => t.title !== 'b1' && /^[bfr]/.test(t.title)), JSON.stringify(like.tracks.map((t: any) => t.title)));
  fit = await s.ok('GET', '/described?q=rain');
  assert.deepEqual([fit.available, fit.tracks, fit.by], [true, [], null]);

  // Switched off: the server says that nobody here can tell.
  await s.ok('PUT', '/plugins/picker', { enabled: false });
  assert.deepEqual(await s.ok('GET', '/described?q=rain'), { available: false, tracks: [], by: null });
  assert.equal((await s.ok('GET', `/tracks/${s.track('b1')}/similar`)).by, null);
  assert.equal((await s.call('GET', '/tracks/nope/similar', { token: s.token })).status, 404);
  assert.equal((await s.call('GET', '/described?q=', { token: s.token })).status, 400);
  assert.equal((await s.call('GET', '/described?q=rain')).status, 401);
});

test('a Daily Mix by a plugin: told the artist, their songs the listener plays most and who is near; the same all day', async () => {
  const asked: ArtistMixWanted[] = [];
  let on = true;
  const s = await setup(() => ({ artistMix: async (w) => (asked.push(w), on ? ['j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'r1'].map(s.track) : null) }));
  for (const [i, title] of ['b3', 'b3', 'b5'].entries()) {
    s.services.db.run('INSERT INTO plays (user_id, track_id, played_at) VALUES (?, ?, ?)', s.me, s.track(title), s.clock.now - (i + 1) * 3_600_000);
  }
  const [mix] = await s.ok('GET', '/home/stations');
  assert.equal(mix.title, 'Band Mix');
  const songs = (await s.ok('GET', `/mixes/${encodeURIComponent(mix.id)}`)).tracks.map((t: any) => t.title);
  assert.equal(songs[0][0], 'b');
  // What the plugin picked is in it, around the artist's own songs.
  for (const title of ['j1', 'j2', 'j3', 'r1']) assert.ok(songs.includes(title), `${title} in ${songs}`);
  assert.equal(asked.length, 1, 'made once, kept for the day');
  const w = asked[0]!;
  assert.deepEqual([w.artist.name, w.listener, [...w.songs].sort(), w.day], ['Band', s.me, [s.track('b3'), s.track('b5')].sort(), '2027-01-15']);
  assert.equal(w.near[s.artist('Band')], 1);
  assert.ok(w.near[s.artist('Friend')]! < 1 && w.near[s.artist('Friend')]! > 0);
  assert.equal(w.near[s.artist('Jazzer')], undefined);

  // The next day it has no answer: the mix by the rules, as without it.
  on = false;
  s.clock.now += 86_400_000;
  const next = (await s.ok('GET', `/mixes/${encodeURIComponent(mix.id)}`)).tracks.map((t: any) => t.title);
  assert.ok(next.length >= 10 && next[0][0] === 'b', String(next));
  assert.equal(asked.length, 2);
});

test('a plugin reads the library and answers its own service, only for the key it names', async () => {
  const s = await setup((host) => {
    host.serve('a-long-key-nobody-guesses', async ({ method, path: p, query, body }) => {
      const lib = host.library;
      if (method === 'POST') return { status: 201, json: { got: body } };
      if (p === 'songs') return { json: lib.songs(Number(query.after) || 0, Number(query.limit) || 100) };
      if (p === 'rest') {
        return { json: {
          ids: lib.songIds().length, plays: lib.plays(null, 10), more: lib.plays({ at: Number(query.at), listener: query.listener!, song: query.song! }, 10), playCount: lib.playCount(),
          listens: lib.listens(0, 10), likes: lib.likes(), hidden: lib.hidden(), listeners: lib.listeners(), listening: lib.listening(), tz: lib.timeZone,
        } };
      }
      if (p.startsWith('audio/')) {
        const file = await lib.audio(p.slice(6));
        return file && { file };
      }
      return null;
    });
    return {};
  });
  const ask = (method: string, p: string, key?: string, more: { body?: unknown; headers?: Record<string, string> } = {}) =>
    s.app.inject({ method: method as 'GET', url: `/api/v1/plugins/picker/serve/${p}`, headers: { ...(key && { 'x-plugin-key': key }), ...more.headers }, ...(more.body !== undefined && { payload: more.body as object }) });
  const key = 'a-long-key-nobody-guesses';

  // Without the key, with a wrong one, with a signed-in admin's token, or for a plugin that is not there: nothing.
  assert.equal((await ask('GET', 'songs')).statusCode, 401);
  assert.equal((await ask('GET', 'songs', 'a-long-key-nobody-guessed')).statusCode, 401);
  assert.equal((await ask('GET', 'songs', undefined, { headers: { authorization: `Bearer ${s.token}` } })).statusCode, 401);
  assert.equal((await s.app.inject({ url: '/api/v1/plugins/nobody/serve/songs', headers: { 'x-plugin-key': key } })).statusCode, 401);

  const first = (await ask('GET', 'songs?limit=3', key)).json();
  assert.equal(first.length, 3);
  assert.deepEqual(Object.keys(first[0]).sort(), ['addedAt', 'album', 'artists', 'durationMs', 'genres', 'id', 'seq', 'title', 'year']);
  const b1 = (await ask('GET', 'songs', key)).json().find((x: any) => x.title === 'b1');
  assert.deepEqual([b1.artists, b1.album, b1.genres, b1.durationMs], [[{ id: s.artist('Band'), name: 'Band' }], { id: s.album('LP'), title: 'LP' }, ['Rock'], 180_000]);
  const rest = (await ask('GET', `songs?after=${first[2].seq}`, key)).json();
  assert.equal(rest.length, 24 - 3);
  assert.ok(rest.every((x: any) => x.seq > first[2].seq));

  // The listening: plays oldest first and on from any one of them, how listens went, likes and hidden songs.
  const db = s.services.db;
  for (const [i, title] of ['b1', 'b2', 'b3'].entries()) db.run('INSERT INTO plays (user_id, track_id, played_at, client) VALUES (?, ?, ?, ?)', s.me, s.track(title), 1000 + i, 'Phone');
  db.run("INSERT INTO play_events (user_id, track_id, started_at, played_ms, end_ms, reason, shuffled, client) VALUES (?, ?, 1000, 5000, 5000, 'skipped', 1, 'Phone')", s.me, s.track('b1'));
  db.run('INSERT INTO track_likes (user_id, track_id, liked_at) VALUES (?, ?, 5)', s.me, s.track('b2'));
  await s.ok('PUT', `/hidden/tracks/${s.track('b3')}`);
  await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('b1')] } });
  const r = (await ask('GET', `rest?at=1000&listener=${s.me}&song=${s.track('b1')}`, key)).json();
  assert.equal(r.ids, 24);
  assert.deepEqual(r.plays.map((p: any) => [p.song, p.at, p.listener, p.client]), ['b1', 'b2', 'b3'].map((t, i) => [s.track(t), 1000 + i, s.me, 'Phone']));
  assert.deepEqual(r.more.map((p: any) => p.song), [s.track('b2'), s.track('b3')]);
  assert.equal(r.playCount, 3);
  assert.deepEqual(r.listens.map((e: any) => [e.song, e.playedMs, e.durationMs, e.reason, e.shuffled]), [[s.track('b1'), 5000, 180_000, 'skipped', true]]);
  assert.deepEqual([r.likes.map((x: any) => x.song), r.hidden.map((x: any) => x.song), r.listeners], [[s.track('b2')], [s.track('b3')], [s.me]]);
  assert.equal(r.listening, true);
  assert.equal(typeof r.tz, 'string');

  // A song's audio, whole or a range of it, as a decoder asks.
  const whole = await ask('GET', `audio/${s.track('b1')}`, key);
  assert.deepEqual([whole.statusCode, whole.headers['content-type'], whole.rawPayload.length], [200, 'audio/mpeg', 4096]);
  const part = await ask('GET', `audio/${s.track('b1')}`, key, { headers: { range: 'bytes=100-199' } });
  assert.deepEqual([part.statusCode, part.headers['content-range'], part.rawPayload.length], [206, 'bytes 100-199/4096', 100]);
  assert.ok(part.rawPayload.equals(whole.rawPayload.subarray(100, 200)));
  assert.equal((await ask('GET', 'audio/nope', key)).statusCode, 404);
  assert.equal((await ask('GET', 'nothing', key)).statusCode, 404);
  const posted = await ask('POST', 'anything', key, { body: { a: 1 } });
  assert.deepEqual([posted.statusCode, posted.json()], [201, { got: { a: 1 } }]);

  // Switched off: it answers nothing any more.
  await s.ok('PUT', '/plugins/picker', { enabled: false });
  assert.equal((await ask('GET', 'songs', key)).statusCode, 401);
});

test('a plugin\'s task is listed with the server\'s while the plugin is on; its timers stop with it', async () => {
  let ticks = 0;
  let line = 'Heard 3 of 10 songs';
  const s = await setup((host) => {
    host.every(5, () => { ticks++; });
    host.task({ name: 'Picker', description: 'Learns.', daily: '04:00', info: () => line, run: async (step) => (step('Thinking'), 'thought about it') });
    return {};
  });
  const mine = async () => (await s.ok('GET', '/tasks')).find((t: any) => t.id === 'plugin-picker');
  let task = await mine();
  assert.deepEqual([task.name, task.info, task.schedule, task.lastRun], ['Picker', 'Heard 3 of 10 songs', { mode: 'daily', at: '04:00' }, null]);
  line = 'Heard all 10 songs';
  assert.equal((await mine()).info, 'Heard all 10 songs');
  await s.ok('POST', '/tasks/plugin-picker/run');
  await s.services.scheduler.idle();
  assert.deepEqual([(await mine()).lastRun.ok, (await mine()).lastRun.summary], [true, 'thought about it']);
  // The admin's schedule for it is kept through switching the plugin off and on.
  await s.ok('PUT', '/tasks/plugin-picker/schedule', { schedule: { mode: 'off' } });
  await soon(1100);
  assert.equal(ticks, 1, 'once shortly after it started');

  await s.ok('PUT', '/plugins/picker', { enabled: false });
  assert.equal(await mine(), undefined);
  const stopped = ticks;
  await soon(1100);
  assert.equal(ticks, stopped);
  await s.ok('PUT', '/plugins/picker', { enabled: true });
  task = await mine();
  assert.deepEqual([task.schedule, task.lastRun.summary], [{ mode: 'off' }, 'thought about it']);
  s.services.plugins.stop();
});

test('the command line lists plugins, switches one on and sets it up; a secret is never printed; a running server takes it up', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-cli-'));
  const dir = path.join(root, 'data', 'plugins', 'example');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.js'), `export default {
    id: 'example', name: 'Example', description: 'For the tests.', version: '1.0.0',
    settings: [
      { key: 'address', label: 'Address', type: 'text', default: '' },
      { key: 'key', label: 'Key', type: 'secret' },
      { key: 'limit', label: 'Limit', type: 'number', min: 1, max: 10, default: 5 },
      { key: 'next', label: 'Use it', type: 'toggle', default: true },
    ],
    setup: (host) => (host.setting('address') ? { nextSongs: async () => [host.setting('key')] } : {}),
  };`);
  const cli = (args: string[], input?: string) => {
    const out = spawnSync(process.execPath, [path.join(import.meta.dirname, '../src/cli.ts'), 'plugin', ...args], {
      env: { ...process.env, DATA_DIR: path.join(root, 'data'), MUSIC_DIR: path.join(root, 'music') }, encoding: 'utf8', ...(input !== undefined && { input }),
    });
    return { code: out.status, text: out.stdout + out.stderr };
  };
  assert.match(cli([]).text, /off\s+example\s+Example/);
  assert.match(cli([]).text, /on\s+lyrics/);
  assert.match(cli(['example']).text, /Example \(example\) 1\.0\.0: off[\s\S]*key\s+\(not set\)/);

  // A server running on the same database, started before any of it was set.
  const db = openDb(path.join(root, 'data', 'slopify.db'));
  const running = new Plugins({ db, log: () => {}, version: '0' });
  await running.load(path.join(root, 'data', 'plugins'), false);
  assert.equal(running.providers('nextSongs').length, 0);

  assert.match(cli(['example', 'enable']).text, /: on\n[\s\S]*quarter of a minute/);
  assert.equal(cli(['example', 'set', 'address', '192.0.2.7:8097']).code, 0);
  // A secret from standard input, so that it is not in the shell history; never echoed, by "set" or by "show".
  const set = cli(['example', 'set', 'key', '-'], 'hunter2-hunter2-hunter2\n');
  assert.equal(set.code, 0);
  assert.equal(cli(['example', 'set', 'limit', '99']).code, 0);
  assert.equal(cli(['example', 'set', 'next', 'off']).code, 0);
  const shown = cli(['example', 'show']);
  assert.match(shown.text, /address\s+192\.0\.2\.7:8097/);
  assert.match(shown.text, /key\s+\(set\)/);
  assert.match(shown.text, /limit\s+10\b/);
  assert.match(shown.text, /next\s+false/);
  assert.match(shown.text, /does: nextSongs/);
  for (const out of [set, shown]) assert.equal(out.text.includes('hunter2'), false);

  // Nonsense is refused, with what there is.
  assert.deepEqual([cli(['nobody']).code, cli(['example', 'set', 'nope', '1']).code, cli(['example', 'set', 'limit', 'many']).code, cli(['example', 'dance']).code], [1, 2, 2, 2]);
  assert.match(cli(['example', 'set', 'nope', '1']).text, /has no setting "nope"\. It has: address, key, limit, next/);

  // The running server sees what was saved behind its back, and starts the plugin with it.
  await running.refresh();
  const [provider] = running.providers('nextSongs');
  assert.deepEqual(await provider!.ask({} as NextWanted), ['hunter2-hunter2-hunter2']);
  assert.equal(cli(['example', 'disable']).code, 0);
  await running.refresh();
  assert.equal(running.providers('nextSongs').length, 0);
  db.close();
});
