import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { Plugin } from '../src/plugins/api.ts';
import open from '../../plugins/open/plugin.ts';
import { testServer } from './helpers.ts';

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

test('the open-sources plugin: lyrics from LRCLIB, the exact recording first, else the nearest in length', async () => {
  const calls: { url: string; agent: string | undefined }[] = [];
  let routes: Record<string, { status: number; body?: unknown }> = {};
  const s = await testServer({}, { pluginFetch: (url, init) => internet(routes, calls)(url, init) });
  await s.services.plugins.add(open, true);
  const token = await s.login('admin', 'first-password');
  const [listed] = (await s.call('GET', '/plugins', { token })).body;
  assert.deepEqual([listed.id, listed.builtIn, listed.enabled, listed.provides], ['open', true, true, ['lyrics']]);
  const ask = () => s.services.plugins.providers('lyrics')[0]!.ask({ title: 'Song', artist: 'Band', album: 'LP', durationMs: 200_400 });

  routes = { '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: '[00:01.00]hi', plainLyrics: 'hi' } } };
  assert.deepEqual(await ask(), { synced: '[00:01.00]hi', plain: 'hi' });
  assert.equal(calls[0]!.url, 'https://lrclib.net/api/get?track_name=Song&artist_name=Band&album_name=LP&duration=200');
  assert.match(calls[0]!.agent!, /^Slopify\/\S+ \(open plugin\)$/);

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
  await assert.rejects(ask(), /503/);

  // Pointed at a mirror; emptied, lyrics are not looked up at all.
  routes = { '/api/get': { status: 200, body: { duration: 200, instrumental: false, syncedLyrics: null, plainLyrics: 'words' } } };
  await s.call('PUT', '/plugins/open', { token, body: { values: { lrclib: 'https://lyrics.home.example/' } } });
  await ask();
  assert.ok(calls.at(-1)!.url.startsWith('https://lyrics.home.example/api/get?'));
  const none = (await s.call('PUT', '/plugins/open', { token, body: { values: { lrclib: '' } } })).body;
  assert.deepEqual(none.provides, []);
});

test('what a plugin finds for a song becomes its lyrics', async () => {
  const s = await testServer({}, { pluginFetch: internet({ '/api/get': { status: 200, body: { duration: 180, instrumental: false, syncedLyrics: '[00:01.00]hello\n[00:02.50]there', plainLyrics: null } } }) });
  s.music.add('Band/LP/01 Song.mp3', { artists: ['Band'], album: 'LP', title: 'Song' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = s.services.db.get<{ id: string }>('SELECT id FROM tracks')!.id;
  assert.equal((await s.call('GET', `/tracks/${id}/lyrics`, { token })).status, 404);
  await s.services.plugins.add(open, true);
  s.clock.now += 25 * 3_600_000; // a song found to have none is looked up again a day later
  const lyrics = await s.call('GET', `/tracks/${id}/lyrics`, { token });
  assert.deepEqual([lyrics.status, lyrics.body.kind, lyrics.body.source, lyrics.body.lines.map((l: any) => l.text)], [200, 'synced', 'open', ['hello', 'there']]);
});
