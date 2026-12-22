import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { Plugin } from '../src/plugins/api.ts';
import lyricsPlugin from '../../plugins/lyrics/plugin.ts';
import { testServer } from './helpers.ts';
import { mooiUnverified, mooiVerified, timedLines } from './timed.ts';

/** What the pretend internet answers, by path. */
const internet = (routes: Record<string, { status: number; body?: unknown }>, calls: { url: string; agent: string | undefined }[] = []) =>
  async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, agent: init.headers['user-agent'] });
    const r = routes[new URL(url).pathname] ?? { status: 404 };
    return new Response(JSON.stringify(r.body ?? null), { status: r.status });
  };

const example = (over: Partial<Plugin> = {}): Plugin => ({
  id: 'example', name: 'Example', description: 'For the tests.', version: '1.2.3',
  settings: [
    { key: 'server', label: 'Server', type: 'text', default: 'https://one.example' },
    { key: 'limit', label: 'Limit', type: 'number', min: 1, max: 10, default: 5 },
    { key: 'key', label: 'API key', type: 'secret' },
  ],
  setup: (host) => ({
    lyrics: async () => ({ plain: `from ${host.setting('server')} with key "${host.setting('key')}" and limit ${host.setting<number>('limit')}` }),
  }),
  ...over,
});

test('a plugin is off until switched on; an admin sets it up; a secret is kept and never shown', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  await s.services.plugins.add(example());
  const me = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });

  const [listed] = (await me('GET', '/plugins')).body;
  assert.deepEqual([listed.id, listed.version, listed.enabled, listed.builtIn, listed.provides, listed.error], ['example', '1.2.3', false, false, [], null]);
  assert.deepEqual(listed.settings.map((x: any) => [x.key, x.type, x.value ?? x.set]), [['server', 'text', 'https://one.example'], ['limit', 'number', 5], ['key', 'secret', false]]);

  const on = (await me('PUT', '/plugins/example', { enabled: true, values: { server: ' https://two.example ', limit: 99, key: 'hunter2' } })).body;
  assert.deepEqual([on.enabled, on.provides], [true, ['lyrics']]);
  assert.deepEqual(on.settings.map((x: any) => x.value ?? x.set), ['https://two.example', 10, true]);
  assert.ok(!JSON.stringify(on).includes('hunter2'));
  // The plugin itself reads what was set.
  const [provider] = s.services.plugins.providers('lyrics');
  assert.deepEqual(await provider!.ask({ title: '', artist: '', album: '', durationMs: 0 }), { plain: 'from https://two.example with key "hunter2" and limit 10' });

  // Only what is given changes; "" forgets a secret; nonsense is refused.
  assert.deepEqual((await me('PUT', '/plugins/example', { values: { key: '' } })).body.settings.map((x: any) => x.value ?? x.set), ['https://two.example', 10, false]);
  assert.equal((await me('PUT', '/plugins/example', { values: { nope: 1 } })).status, 400);
  assert.equal((await me('PUT', '/plugins/example', { values: { limit: 'many' } })).status, 400);
  assert.equal((await me('PUT', '/plugins/missing', { enabled: true })).status, 404);
  // Off: it answers nothing, and its settings are still there for next time.
  const off = (await me('PUT', '/plugins/example', { enabled: false })).body;
  assert.deepEqual([off.enabled, off.provides, off.settings[0].value], [false, [], 'https://two.example']);
  assert.equal(s.services.plugins.providers('lyrics').length, 0);
  // The audit says which settings changed, never to what.
  const audit = JSON.stringify((await me('GET', '/audit')).body);
  assert.ok(audit.includes('plugin.changed') && !audit.includes('hunter2'));
});

test('a plugin that fails to start says why and takes nothing else down; only admins see plugins', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  await s.services.plugins.add(example({ id: 'broken', enabledByDefault: true, setup: () => { throw new Error('the server address is missing'); } }));
  await s.services.plugins.add(example({ enabledByDefault: true }));
  const list = (await s.call('GET', '/plugins', { token })).body;
  assert.deepEqual(list.map((p: any) => [p.id, p.enabled, p.error, p.provides]), [['broken', true, 'the server address is missing', []], ['example', true, null, ['lyrics']]]);
  await assert.rejects(s.services.plugins.add(example()), /two plugins called "example"/);
  await assert.rejects(s.services.plugins.add(example({ id: 'Bad Id' })), /not a plugin id/);

  const made = (await s.call('POST', '/users', { token, body: { name: 'bo', role: 'user' } })).body;
  const bo = await s.login('bo', made.temporaryPassword);
  await s.call('POST', '/auth/password', { token: bo, body: { password: 'bo-new-password' } });
  assert.equal((await s.call('GET', '/plugins', { token: bo })).status, 403);
});

test('plugins are found in a folder: each subfolder with a plugin file; one that does not load is skipped', async () => {
  const s = await testServer();
  const dir = path.join(path.dirname(s.music.dir), 'plugins');
  const write = (name: string, file: string, text: string) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, file), text);
  };
  write('good', 'plugin.js', "export default { id: 'good', name: 'Good', description: 'd', version: '1', enabledByDefault: true, setup: () => ({ albumCover: async () => null }) };");
  write('typed', 'plugin.ts', "const id: string = 'typed';\nexport default { id, name: 'Typed', description: 'd', version: '1', setup: () => ({}) };");
  write('wrong', 'plugin.js', 'export default 42;');
  write('crashes', 'plugin.js', "throw new Error('boom');");
  write('not-a-plugin', 'readme.txt', 'nothing here');
  await s.services.plugins.load(dir, false);
  await s.services.plugins.load(path.join(dir, 'no-such-folder'), false);
  assert.deepEqual(s.services.plugins.list().map((p) => [p.id, p.enabled, p.provides]), [['good', true, ['albumCover']], ['typed', false, []]]);
  assert.equal(s.logs.filter((l) => /was not loaded/.test(l)).length, 2);
});

test('the lyrics plugin: its sources are asked in the order the admin ranks them', async () => {
  const calls: { url: string; agent: string | undefined }[] = [];
  let routes: Record<string, { status: number; body?: unknown }> = {};
  const s = await testServer({}, { pluginFetch: (url, init) => internet(routes, calls)(url, init) });
  await s.services.plugins.add(lyricsPlugin, true);
  const token = await s.login('admin', 'first-password');
  const set = async (values: Record<string, unknown>) => (await s.call('PUT', '/plugins/lyrics', { token, body: { values } })).body;
  const [listed] = (await s.call('GET', '/plugins', { token })).body;
  assert.deepEqual([listed.id, listed.builtIn, listed.enabled, listed.provides], ['lyrics', true, true, ['lyrics']]);
  assert.deepEqual(listed.settings[0].value, ['mooi', 'lrclib']);
  const ask = () => s.services.plugins.providers('lyrics')[0]!.ask({ title: 'Song', artist: 'Band', album: 'LP', durationMs: 200_400 });
  const asked = () => calls.splice(0).map((c) => new URL(c.url).host + new URL(c.url).pathname);

  // LRCLIB: the exact recording first, else the nearest in length. (Mooi has no address yet: not asked.)
  routes = { '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: '[00:01.00]hi', plainLyrics: 'hi' } } };
  assert.deepEqual(await ask(), { synced: '[00:01.00]hi', plain: 'hi' });
  assert.equal(calls[0]!.url, 'https://lrclib.net/api/get?track_name=Song&artist_name=Band&album_name=LP&duration=200');
  assert.match(calls[0]!.agent!, /^Slopify\/\S+ \(lyrics plugin\)$/);
  assert.deepEqual(asked(), ['lrclib.net/api/get']);
  routes = { '/api/search': { status: 200, body: [
    { duration: 240, instrumental: false, syncedLyrics: '[00:01.00]the live version', plainLyrics: null },
    { duration: 202, instrumental: false, syncedLyrics: null, plainLyrics: 'plain but right' },
    { duration: 203, instrumental: false, syncedLyrics: '[00:02.00]synced and right', plainLyrics: null },
  ] } };
  assert.deepEqual(await ask(), { synced: '[00:02.00]synced and right', plain: null });
  routes = { '/api/get': { status: 200, body: { duration: 200, instrumental: true, syncedLyrics: null, plainLyrics: null } } };
  assert.deepEqual(await ask(), { instrumental: true });
  routes = {};
  assert.equal(await ask(), null);
  routes = { '/api/get': { status: 503 } };
  await assert.rejects(ask(), /LRCLIB answered 503/);

  // With a Mooi server named, it is asked first, as ranked; what it lacks, the next has.
  await set({ mooi: 'http://mooi.home.example:8080/' });
  asked();
  routes = { '/v1/lyrics': { status: 200, body: { synced: '[00:03.00]from mooi', plain: null } }, '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: null, plainLyrics: 'from lrclib' } } };
  assert.deepEqual(await ask(), { synced: '[00:03.00]from mooi', plain: null, timing: null });
  assert.deepEqual(asked(), ['mooi.home.example:8080/v1/lyrics']);
  delete routes['/v1/lyrics'];
  assert.deepEqual(await ask(), { synced: null, plain: 'from lrclib' });
  assert.deepEqual(asked(), ['mooi.home.example:8080/v1/lyrics', 'lrclib.net/api/get']);
  // Mooi is down: the next source still answers.
  routes['/v1/lyrics'] = { status: 500 };
  assert.deepEqual(await ask(), { synced: null, plain: 'from lrclib' });
  // ... and when nobody has it, the outage is not taken for "no lyrics".
  routes = { '/v1/lyrics': { status: 500 } };
  await assert.rejects(ask(), /Mooi answered 500/);

  // Ranked the other way round; then one left out; nonsense in the list is dropped.
  routes = { '/v1/lyrics': { status: 200, body: { plain: 'from mooi' } }, '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: null, plainLyrics: 'from lrclib' } } };
  assert.deepEqual((await set({ sources: ['lrclib', 'mooi'] })).settings[0].value, ['lrclib', 'mooi']);
  assert.deepEqual(await ask(), { synced: null, plain: 'from lrclib' });
  assert.deepEqual((await set({ sources: ['mooi', 'nonsense', 'mooi'] })).settings[0].value, ['mooi']);
  asked();
  assert.deepEqual(await ask(), { synced: null, plain: 'from mooi', timing: null });
  assert.deepEqual(asked(), ['mooi.home.example:8080/v1/lyrics']);
  assert.equal((await s.call('PUT', '/plugins/lyrics', { token, body: { values: { sources: 'lrclib' } } })).status, 400);
  // Nothing left to ask: lyrics are not looked up at all.
  assert.deepEqual((await set({ sources: [] })).provides, []);
});

test('the lyrics plugin: Mooi is asked for the time of every character, by the recording when the file names it', async () => {
  const calls: { url: string; agent: string | undefined }[] = [];
  let routes: Record<string, { status: number; body?: unknown }> = {};
  const s = await testServer({}, { pluginFetch: (url, init) => internet(routes, calls)(url, init) });
  await s.services.plugins.add(lyricsPlugin, true);
  const token = await s.login('admin', 'first-password');
  await s.call('PUT', '/plugins/lyrics', { token, body: { values: { mooi: 'http://mooi.home.example:8080', sources: ['lrclib', 'mooi'] } } });
  const song = { title: 'Song', artist: 'Band', album: 'LP', durationMs: 200_400 };
  const ask = (more: object = {}) => s.services.plugins.providers('lyrics')[0]!.ask({ ...song, ...more });
  const asked = () => calls.splice(0).map((c) => new URL(c.url));
  const lrclib = { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: null, plainLyrics: 'from lrclib' } };
  const words: [number, string][] = [[12_340, 'Low water at the wall'], [83_450, 'Wait, wait']];

  // A song that has its lyrics: only Mooi can add anything, so LRCLIB (ranked first) is left alone.
  routes = { '/api/get': lrclib, '/v1/lyrics': { status: 200, body: mooiVerified(words) } };
  const found = await ask({ timed: true, recording: '0A1B2C3D-1111-4222-8333-444455556666' });
  const [url, ...rest] = asked();
  assert.deepEqual([url!.host + url!.pathname, rest.length], ['mooi.home.example:8080/v1/lyrics', 0]);
  assert.deepEqual(Object.fromEntries(url!.searchParams), { title: 'Song', artist: 'Band', album: 'LP', duration: '200', recording: '0a1b2c3d-1111-4222-8333-444455556666', timing: 'char' });
  // Lines, words and characters come through as Mooi sent them; the LRC text has line times only.
  assert.deepEqual(found, {
    synced: '[00:12.34]Low water at the wall\n[01:23.45]Wait, wait',
    plain: 'Low water at the wall\nWait, wait',
    timing: { verified: true, source: 'mooi', lines: timedLines(words) },
  });
  assert.deepEqual(found!.timing!.lines[1]!.words[0], { startMs: 83_450, endMs: 83_950, text: 'Wait,', chars: [
    { char: 'W', startMs: 83_450, endMs: 83_550 }, { char: 'a', startMs: 83_550, endMs: 83_650 }, { char: 'i', startMs: 83_650, endMs: 83_750 },
    { char: 't', startMs: 83_750, endMs: 83_850 }, { char: ',', startMs: 83_850, endMs: 83_950 },
  ] });

  // Something in the tags that is no recording id is not sent along.
  await ask({ timed: true, recording: 'not-an-id' });
  assert.equal(asked()[0]!.searchParams.has('recording'), false);
  // Mooi has only the text: it says so, and is then left alone for a while. Nothing at all, or down: as ever.
  routes['/v1/lyrics'] = { status: 200, body: mooiUnverified(words) };
  assert.deepEqual(await ask({ timed: true }), { synced: '[00:12.34] Low water at the wall\n[01:23.45] Wait, wait', plain: 'Low water at the wall\nWait, wait', timing: null });
  routes['/v1/lyrics'] = { status: 404, body: { error: 'not_found', message: 'No lyrics for that song at that length' } };
  assert.equal(await ask({ timed: true }), null);
  routes['/v1/lyrics'] = { status: 500 };
  await assert.rejects(ask({ timed: true }), /Mooi answered 500/);
  // A song with no lyrics yet: the ranking stands, LRCLIB first.
  routes['/v1/lyrics'] = { status: 200, body: mooiVerified(words) };
  asked();
  assert.deepEqual(await ask(), { synced: null, plain: 'from lrclib' });
  assert.deepEqual(asked().map((u) => u.host), ['lrclib.net']);
  // Without a source that times words, a song that has its lyrics is not asked about anywhere.
  await s.call('PUT', '/plugins/lyrics', { token, body: { values: { sources: ['lrclib'] } } });
  assert.equal(await ask({ timed: true }), null);
  assert.deepEqual(asked(), []);
});

test('from Mooi to the app: a song gets its lyrics and the time of every word, and one that had lyrics gets the times later', async () => {
  const words: [number, string][] = [[1000, 'Hello there'], [4000, 'you']];
  const routes: Record<string, { status: number; body?: unknown }> = { '/v1/lyrics': { status: 200, body: mooiVerified(words) } };
  const s = await testServer({ saveToLibrary: false }, { pluginFetch: (url, init) => internet(routes)(url, init) });
  s.music.add('Band/LP/01 Song.mp3', { artists: ['Band'], album: 'LP', title: 'Song' });
  s.music.add('Band/LP/02 Other.mp3', { artists: ['Band'], album: 'LP', title: 'Other' });
  fs.writeFileSync(path.join(s.music.dir, 'Band/LP/02 Other.lrc'), '[00:01.00]Hello there\n[00:04.00]you\n');
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  await s.services.plugins.add(lyricsPlugin, true);
  await s.call('PUT', '/plugins/lyrics', { token, body: { values: { mooi: 'http://mooi.home.example:8080', sources: ['mooi'] } } });
  const lyrics = async (title: string) => (await s.call('GET', `/tracks/${s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id}/lyrics`, { token })).body;

  const timing = { verified: true, source: 'mooi', lines: timedLines(words) };
  assert.deepEqual(await lyrics('Song'), { kind: 'synced', source: 'lyrics', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
  // A song with lyrics of its own gets the times the moment its lyrics are looked at.
  assert.equal('timing' in (await lyrics('Other')), true);
  await s.call('POST', '/tasks/lyrics/run', { token });
  await s.services.scheduler.idle();
  assert.deepEqual(await lyrics('Other'), { kind: 'synced', source: 'file', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
});

test('what a plugin finds for a song becomes its lyrics', async () => {
  const s = await testServer({}, { pluginFetch: internet({ '/api/get': { status: 200, body: { duration: 180, instrumental: false, syncedLyrics: '[00:01.00]hello\n[00:02.50]there', plainLyrics: null } } }) });
  s.music.add('Band/LP/01 Song.mp3', { artists: ['Band'], album: 'LP', title: 'Song' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = s.services.db.get<{ id: string }>('SELECT id FROM tracks')!.id;
  assert.equal((await s.call('GET', `/tracks/${id}/lyrics`, { token })).status, 404);
  await s.services.plugins.add(lyricsPlugin, true);
  s.clock.now += 25 * 3_600_000; // a song found to have none is looked up again a day later
  const lyrics = await s.call('GET', `/tracks/${id}/lyrics`, { token });
  assert.deepEqual([lyrics.status, lyrics.body.kind, lyrics.body.source, lyrics.body.lines.map((l: any) => l.text)], [200, 'synced', 'lyrics', ['hello', 'there']]);
});
