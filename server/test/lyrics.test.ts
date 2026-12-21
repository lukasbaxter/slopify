import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseLrc, toLrc } from '../src/lyrics/lrc.ts';
import { Lrclib } from '../src/lyrics/lrclib.ts';
import type { Found, LyricsProvider, Wanted } from '../src/lyrics/lyrics.ts';
import { testServer } from './helpers.ts';

const DAY = 86_400_000;

test('LRC: times, repeated lines, offset, tag lines', () => {
  const lines = parseLrc('\uFEFF[ar: Someone]\n[ti: Song]\n[offset: 500]\n[00:10.00]First\n[01:02.50][00:20.00]Chorus\n\n[00:15.5]Second\n[00:30:250]Odd stamp\n');
  assert.deepEqual(lines, [
    { startMs: 10_500, text: 'First' },
    { startMs: 16_000, text: 'Second' },
    { startMs: 20_500, text: 'Chorus' },
    { startMs: 30_750, text: 'Odd stamp' },
    { startMs: 63_000, text: 'Chorus' },
  ]);
  // Plain text stays in its order; a mixed file keeps untimed lines where they were.
  assert.deepEqual(parseLrc('one\ntwo'), [{ startMs: null, text: 'one' }, { startMs: null, text: 'two' }]);
  assert.deepEqual(parseLrc('[00:05.00]b\nnote\n[00:01.00]a').map((l) => l.text), ['a', 'note', 'b']);
});

test('LRC: pieces timed inside a line, down to single characters', () => {
  const [line, next] = parseLrc('[00:12.00]<00:12.00>Hel<00:12.30>lo <00:12.80>world<00:13.50>\n[00:14.00]<00:14.00>la<00:14.40>la\n');
  assert.equal(line!.text, 'Hello world');
  assert.deepEqual(line!.parts, [
    { startMs: 12_000, endMs: 12_300, text: 'Hel' },
    { startMs: 12_300, endMs: 12_800, text: 'lo ' },
    { startMs: 12_800, endMs: 13_500, text: 'world' },
  ]);
  assert.equal(line!.parts!.map((p) => p.text).join(''), 'Hello world');
  // No closing time on the last line: its last piece runs a second.
  assert.deepEqual(next!.parts!.at(-1), { startMs: 14_400, endMs: 15_400, text: 'la' });
  // No closing time, but a line follows: the piece ends there.
  assert.equal(parseLrc('[00:01.00]<00:01.00>a<00:01.50>b\n[00:03.00]c')[0]!.parts!.at(-1)!.endMs, 3000);
  // A line sung twice carries its pieces to the second time.
  const twice = parseLrc('[00:10.00][00:50.00]<00:10.00>oh <00:10.50>yeah<00:11.00>');
  assert.deepEqual(twice[1]!.parts!.map((p) => [p.startMs, p.endMs]), [[50_000, 50_500], [50_500, 51_000]]);
});

test('LRC: written back out it reads the same', () => {
  const text = '[00:12.00]<00:12.00>Hel<00:12.30>lo <00:12.80>world<00:13.50>\n[00:14.00]Plain line\n[61:01.25]Late\n';
  assert.equal(toLrc(parseLrc(text)), text);
  assert.equal(toLrc(parseLrc('just\nwords')), 'just\nwords\n');
});

/** A lyrics provider that answers from a list and records what it was asked. */
function provider(answers: Record<string, Found | null | Error>) {
  const asked: Wanted[] = [];
  const p: LyricsProvider = {
    name: 'fake',
    async find(t) {
      asked.push(t);
      const a = answers[t.title];
      if (a instanceof Error) throw a;
      return a ?? null;
    },
  };
  return { p, asked, answers };
}

async function setup(answers: Record<string, Found | null | Error> = {}, config = {}) {
  const fake = provider(answers);
  const s = await testServer(config, { lyricsProviders: [fake.p] });
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A', 'B'], album: 'One', title: 'Alpha' });
  s.music.add('A/One/02 Beta.mp3', { artists: ['A'], album: 'One', title: 'Beta' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const get = (title: string) => s.call('GET', `/tracks/${id(title)}/lyrics`, { token });
  const lrc = (rel: string) => path.join(s.music.dir, rel);
  return { ...s, ...fake, token, id, get, lrc };
}

test('a .lrc beside the song is used, and an edit to it is noticed', async () => {
  const s = await setup();
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '[00:01.00]From the file\n');
  const first = await s.get('Alpha');
  assert.deepEqual(first.body, { kind: 'synced', source: 'file', lines: [{ startMs: 1000, text: 'From the file' }] });
  assert.equal(s.asked.length, 0, 'no server was asked');

  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), 'Edited, plain now\n');
  fs.utimesSync(s.lrc('A/One/01 Alpha.lrc'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual((await s.get('Alpha')).body, { kind: 'plain', source: 'file', lines: [{ startMs: null, text: 'Edited, plain now' }] });
});

test('with none beside the song, the lyrics server is asked, and its answer saved as a .lrc', async () => {
  const s = await setup({ Alpha: { kind: 'synced', lines: [{ startMs: 2000, text: 'From the server' }] } });
  const res = await s.get('Alpha');
  assert.deepEqual(res.body, { kind: 'synced', source: 'fake', lines: [{ startMs: 2000, text: 'From the server' }] });
  assert.deepEqual(s.asked, [{ title: 'Alpha', artist: 'A', album: 'One', durationMs: 180_000 }]);
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), '[00:02.00]From the server\n');
  // Kept: asking again does not ask the server again.
  await s.get('Alpha');
  assert.equal(s.asked.length, 1);
  assert.equal((await s.call('GET', '/tracks/nope/lyrics', { token: s.token })).status, 404);
});

test('nothing in the library is written when saving is off, and nothing there is ever overwritten', async () => {
  const off = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'words' }] } }, { saveToLibrary: false });
  assert.equal((await off.get('Alpha')).status, 200);
  assert.equal(fs.existsSync(off.lrc('A/One/01 Alpha.lrc')), false);

  const s = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'from the server' }] } });
  // An empty leftover is not lyrics, but it is still not ours to replace.
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '');
  assert.equal((await s.get('Alpha')).body.source, 'fake');
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), '');
});

test('a song with no lyrics is asked about again daily for a week, then weekly', async () => {
  const s = await setup();
  const asks = async () => {
    await s.get('Beta');
    return s.asked.length;
  };
  assert.equal((await s.get('Beta')).status, 404);
  assert.equal(await asks(), 1, 'not again at once');
  s.clock.now += DAY + 1000;
  assert.equal(await asks(), 2);
  s.clock.now += 6 * DAY;
  assert.equal(await asks(), 3);
  // That was more than a week after the first try: weekly from here.
  s.clock.now += 2 * DAY;
  assert.equal(await asks(), 3);
  s.clock.now += 5 * DAY + 1000;
  assert.equal(await asks(), 4);

  // "Look again now" does not wait for any of that.
  s.answers.Beta = { kind: 'plain', lines: [{ startMs: null, text: 'found at last' }] };
  const fresh = await s.call('POST', `/tracks/${s.id('Beta')}/lyrics/refresh`, { token: s.token });
  assert.equal(fresh.body.lines[0].text, 'found at last');
});

test('a lyrics server that is down is not taken for "no lyrics"', async () => {
  const s = await setup({ Alpha: new Error('connection refused') });
  assert.equal((await s.get('Alpha')).status, 404);
  assert.ok(s.logs.some((l) => l.includes('connection refused')));
  s.clock.now += 2 * 3_600_000;
  s.answers.Alpha = { kind: 'instrumental', lines: [] };
  assert.deepEqual((await s.get('Alpha')).body, { kind: 'instrumental', source: 'fake', lines: [] });
  assert.equal(fs.existsSync(s.lrc('A/One/01 Alpha.lrc')), false, 'nothing to save for an instrumental');
});

test('the lyrics task goes through songs without lyrics', async () => {
  const s = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'la' }] } });
  fs.writeFileSync(s.lrc('A/One/02 Beta.lrc'), '[00:01.00]beside\n');
  await s.call('POST', '/tasks/lyrics/run', { token: s.token });
  await s.services.scheduler.idle();
  const task = (await s.call('GET', '/tasks', { token: s.token })).body.find((t: { id: string }) => t.id === 'lyrics');
  assert.equal(task.lastRun.summary, '2 of 2 songs got lyrics');
  assert.equal(task.info, '2 of 2 songs have lyrics, 0 are instrumental');
  assert.deepEqual(s.asked.map((a) => a.title), ['Alpha']);

  // With the server switched off for the task, only files and tags are read.
  const t = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'la' }] } });
  await t.call('PUT', '/tasks/lyrics/settings', { token: t.token, body: { values: { online: false } } });
  await t.call('POST', '/tasks/lyrics/run', { token: t.token });
  await t.services.scheduler.idle();
  assert.equal(t.asked.length, 0);
});

test('LRCLIB: the exact recording first, else the nearest in length; an outage is an error', async () => {
  const calls: string[] = [];
  const server = (routes: Record<string, { status: number; body?: unknown }>) =>
    new Lrclib('https://lyrics.example/', 'Test/1', async (url, headers) => {
      calls.push(url);
      assert.equal(headers['user-agent'], 'Test/1');
      const r = routes[new URL(url).pathname] ?? { status: 404 };
      return { status: r.status, json: async () => r.body };
    });
  const wanted = { title: 'Song', artist: 'Band', album: 'LP', durationMs: 200_400 };

  const exact = await server({ '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: '[00:01.00]hi', plainLyrics: 'hi' } } }).find(wanted);
  assert.deepEqual(exact, { kind: 'synced', lines: [{ startMs: 1000, text: 'hi' }] });
  assert.equal(calls[0], 'https://lyrics.example/api/get?track_name=Song&artist_name=Band&album_name=LP&duration=200');

  const searched = await server({
    '/api/search': { status: 200, body: [
      { duration: 240, instrumental: false, syncedLyrics: '[00:01.00]the live version', plainLyrics: null },
      { duration: 202, instrumental: false, syncedLyrics: null, plainLyrics: 'plain but right' },
      { duration: 203, instrumental: false, syncedLyrics: '[00:02.00]synced and right', plainLyrics: null },
    ] },
  }).find(wanted);
  assert.deepEqual(searched, { kind: 'synced', lines: [{ startMs: 2000, text: 'synced and right' }] });

  assert.deepEqual(await server({ '/api/get': { status: 200, body: { duration: 200, instrumental: true, syncedLyrics: null, plainLyrics: null } } }).find(wanted), { kind: 'instrumental', lines: [] });
  assert.equal(await server({}).find(wanted), null);
  await assert.rejects(server({ '/api/get': { status: 503 } }).find(wanted), /503/);
});
