// The Brain plugin against a pretend brain service: what it asks, what it
// lets the service read, and what its task says.
import assert from 'node:assert/strict';
import test from 'node:test';
import brain, { serviceAddress, statusLine } from '../../plugins/brain/plugin.ts';
import { testServer } from './helpers.ts';

const KEY = 'k'.repeat(32);
const phone = { id: 'phone-1', name: 'Phone', kind: 'phone', canPlay: true };
const soon = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup() {
  const calls: { path: string; key: string | undefined; body: any }[] = [];
  const service: { status: any; answers: Record<string, { status: number; body?: unknown }> } = { status: { phase: 'idle', songs: 4, heard: 4, left: 0 }, answers: {} };
  const s = await testServer({}, {
    pluginFetch: async (url, init) => {
      const u = new URL(url);
      assert.equal(u.origin, 'http://brain.example:8097');
      calls.push({ path: u.pathname, key: init.headers['x-brain-key'], body: init.body ? JSON.parse(init.body) : null });
      if (u.pathname === '/status') return new Response(JSON.stringify(service.status), { status: 200 });
      const a = service.answers[u.pathname] ?? { status: 404 };
      return new Response(JSON.stringify(a.body ?? null), { status: a.status });
    },
  });
  for (const [artist, title] of [['Band', 'b1'], ['Band', 'b2'], ['Other', 'o1'], ['Other', 'o2']] as const) {
    s.music.add(`${artist}/LP/${title}.mp3`, { artists: [artist], albumArtist: artist, album: 'LP', title, genres: ['Rock'], year: 1999 });
  }
  await s.services.scanner.scan();
  await s.services.plugins.add(brain, true);
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const ok = async (method: string, p: string, body?: unknown) => {
    const res = await s.call(method, p, { token, ...(body !== undefined && { body }), headers: { 'x-device-id': phone.id } });
    assert.equal(res.status, 200, `${method} ${p}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const reads = (p: string, key = KEY) => s.app.inject({ url: `/api/v1/plugins/brain/serve/${p}`, headers: { 'x-plugin-key': key } });
  await ok('POST', '/session/report', { device: phone, entryId: null, positionMs: 0, playing: false });
  return { ...s, calls, service, token, track, ok, reads, me: db.get<{ id: string }>('SELECT id FROM users')!.id };
}

test('the Brain plugin is off and silent until it has a key and an address; a short key is refused', async () => {
  const s = await setup();
  let p = (await s.ok('GET', '/plugins')).find((x: any) => x.id === 'brain');
  assert.deepEqual([p.enabled, p.provides, p.builtIn], [false, [], true]);
  assert.equal((await s.reads('settings')).statusCode, 401);

  p = await s.ok('PUT', '/plugins/brain', { enabled: true });
  assert.deepEqual([p.provides, p.error], [[], null]);
  p = await s.ok('PUT', '/plugins/brain', { values: { key: 'short' } });
  assert.match(p.error, /too short/);
  assert.equal((await s.reads('settings', 'short')).statusCode, 401);

  // With the key alone the service can already read (it starts listening); Slopify asks it once it knows where it is.
  p = await s.ok('PUT', '/plugins/brain', { values: { key: KEY } });
  assert.deepEqual([p.provides, p.error], [[], null]);
  assert.equal((await s.reads('settings')).statusCode, 200);
  p = await s.ok('PUT', '/plugins/brain', { values: { address: 'brain.example:8097/' } });
  assert.deepEqual(p.provides, ['nextSongs', 'similarSongs', 'songsForWords']);
  p = await s.ok('PUT', '/plugins/brain', { values: { next: false, mixes: true } });
  assert.deepEqual(p.provides, ['similarSongs', 'songsForWords', 'artistMix']);
  assert.ok(!JSON.stringify(p).includes(KEY));
  assert.deepEqual([serviceAddress(' 192.0.2.7:8097/ '), serviceAddress('https://brain.example'), serviceAddress('')], ['http://192.0.2.7:8097', 'https://brain.example', '']);
  s.services.plugins.stop();
});

test('the brain service reads the library, the listening and the rules through the plugin, with the key', async () => {
  const s = await setup();
  await s.ok('PUT', '/plugins/brain', { enabled: true, values: { key: KEY, power: 'cpu', fromHour: 1, toHour: 7, pauseListening: true, location: 'Lisbon, Portugal' } });
  const db = s.services.db;
  db.run('INSERT INTO plays (user_id, track_id, played_at, client) VALUES (?, ?, 1000, ?), (?, ?, 2000, ?)', s.me, s.track('b1'), 'Phone', s.me, s.track('o1'), 'Phone');
  db.run("INSERT INTO play_events (user_id, track_id, started_at, played_ms, end_ms, reason, shuffled, client) VALUES (?, ?, 1000, 4000, 4000, 'skipped', 0, 'Phone')", s.me, s.track('b1'));
  db.run('INSERT INTO track_likes (user_id, track_id, liked_at) VALUES (?, ?, 7)', s.me, s.track('b2'));
  await s.ok('PUT', `/hidden/tracks/${s.track('o2')}`);

  const rules = (await s.reads('settings')).json();
  assert.deepEqual(rules.settings, { enabled: true, power: 'cpu', fromHour: 1, toHour: 7, pauseListening: true, location: 'Lisbon, Portugal' });
  assert.deepEqual([rules.listening, typeof rules.tz], [false, 'string']);

  const catalog = (await s.reads('catalog?after=0')).json().items;
  assert.equal(catalog.length, 4);
  const b1 = catalog.find((x: any) => x.title === 'b1');
  assert.deepEqual(Object.keys(b1).sort(), ['added_at', 'album', 'album_id', 'artist', 'artist_ids', 'duration_ms', 'genres', 'id', 'seq', 'title', 'year']);
  assert.deepEqual([b1.artist, b1.artist_ids.length, b1.album, b1.genres, b1.year, b1.duration_ms], ['Band', 1, 'LP', ['Rock'], 1999, 180_000]);
  assert.deepEqual((await s.reads(`catalog?after=${catalog[2].seq}`)).json().items.length, 1);
  assert.deepEqual((await s.reads('ids')).json().ids.sort(), catalog.map((x: any) => x.id).sort());

  const plays = (await s.reads('plays')).json();
  assert.deepEqual(plays, { items: [{ user_id: s.me, track_id: s.track('b1'), at: 1000, client: 'Phone' }, { user_id: s.me, track_id: s.track('o1'), at: 2000, client: 'Phone' }], total: 2 });
  assert.deepEqual((await s.reads(`plays?at=1000&listener=${s.me}&song=${s.track('b1')}`)).json().items.map((x: any) => x.at), [2000]);
  const [event] = (await s.reads('events?after=0')).json().items;
  assert.deepEqual([event.track_id, event.ms_played, event.duration_ms, event.reason, event.shuffle], [s.track('b1'), 4000, 180_000, 'skipped', 'off']);
  const taste = (await s.reads('taste')).json();
  assert.deepEqual([taste.likes.map((x: any) => x.track_id), taste.dislikes.map((x: any) => x.track_id), taste.users], [[s.track('b2')], [s.track('o2')], [s.me]]);

  const audio = await s.app.inject({ url: `/api/v1/plugins/brain/serve/audio/${s.track('b1')}`, headers: { 'x-plugin-key': KEY, range: 'bytes=0-99' } });
  assert.deepEqual([audio.statusCode, audio.rawPayload.length], [206, 100]);
  assert.equal((await s.reads('audio/nope')).statusCode, 404);
  // Reading only.
  assert.equal((await s.app.inject({ method: 'POST', url: '/api/v1/plugins/brain/serve/catalog', headers: { 'x-plugin-key': KEY }, payload: {} })).statusCode, 404);
  s.services.plugins.stop();
});

test('Slopify asks the brain what plays next, for songs like a song and for words; while it is still learning the rules pick', async () => {
  const s = await setup();
  await s.ok('PUT', '/plugins/brain', { enabled: true, values: { key: KEY, address: 'http://brain.example:8097' } });
  s.service.answers['/recommend'] = { status: 200, body: { items: [s.track('o2'), s.track('o1')], model: 1 } };
  let session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('b1')] } });
  await soon();
  session = await s.ok('GET', '/session');
  assert.deepEqual(session.upNext.map((e: any) => e.track.title).slice(0, 2), ['o2', 'o1']);
  const asked = s.calls.find((c) => c.path === '/recommend')!;
  assert.equal(asked.key, KEY);
  assert.deepEqual([asked.body.user, asked.body.mode, asked.body.seeds, asked.body.n, asked.body.client, asked.body.exclude], [s.me, 'continue', [s.track('b1')], 25, 'Phone', [s.track('b1')]]);
  assert.ok(Array.isArray(asked.body.recent) && typeof asked.body.now === 'number');

  s.service.answers['/similar'] = { status: 200, body: { items: [s.track('o1')] } };
  s.service.answers['/search'] = { status: 200, body: { items: [{ id: s.track('b2'), sound: 0.41, known: false }, { id: 'gone', sound: 0.4 }] } };
  const like = await s.ok('GET', `/tracks/${s.track('b1')}/similar`);
  assert.deepEqual([like.by, like.tracks.map((t: any) => t.title)], ['brain', ['o1']]);
  assert.deepEqual(s.calls.find((c) => c.path === '/similar')!.body, { user: s.me, seeds: [s.track('b1')], n: 25, exclude: [s.track('b1')] });
  const fit = await s.ok('GET', '/described?q=soft%20guitar');
  assert.deepEqual([fit.available, fit.by, fit.tracks.map((t: any) => t.title)], [true, 'brain', ['b2']]);
  assert.equal(s.calls.find((c) => c.path === '/search')!.body.text, 'soft guitar');

  // "No model yet" is not a failure: the rules pick, and it is asked again the next time.
  s.service.answers['/similar'] = { status: 503, body: { detail: 'no model yet' } };
  assert.equal((await s.ok('GET', `/tracks/${s.track('b1')}/similar`)).by, null);
  s.service.answers['/similar'] = { status: 200, body: { items: [s.track('o2')] } };
  assert.equal((await s.ok('GET', `/tracks/${s.track('b1')}/similar`)).by, 'brain');
  // A wrong key is: said in the log, and the rules pick.
  s.service.answers['/similar'] = { status: 401 };
  assert.equal((await s.ok('GET', `/tracks/${s.track('b1')}/similar`)).by, null);
  assert.ok(s.logs.some((l) => l.includes('the key is not the same on both sides')));
  s.services.plugins.stop();
});

test('the Brain task says what the service is doing, and running it retrains', async () => {
  const s = await setup();
  s.service.status = { phase: 'listening', songs: 176_000, heard: 12_500, left: 163_500, eta_s: 30_000, undecodable: 3, last_train: null };
  await s.ok('PUT', '/plugins/brain', { enabled: true, values: { key: KEY, address: 'brain.example:8097' } });
  const mine = async () => (await s.ok('GET', '/tasks')).find((t: any) => t.id === 'plugin-brain');
  assert.deepEqual([(await mine()).name, (await mine()).info, (await mine()).schedule], ['Brain', 'Connecting…', { mode: 'daily', at: '04:00' }]);
  await soon(1100);
  assert.equal((await mine()).info, "Heard 12,500 of 176,000 songs, about 8 h to go · 3 won't decode");
  assert.deepEqual(await s.ok('POST', '/plugins/brain/actions/check'), { ok: true, message: "Heard 12,500 of 176,000 songs, about 8 h to go · 3 won't decode" });

  // Run now: asks it to train, and waits until it says it has.
  s.service.answers['/train'] = { status: 200, body: { queued: true } };
  await s.ok('POST', '/tasks/plugin-brain/run');
  await soon(200);
  assert.ok(s.calls.some((c) => c.path === '/train' && c.key === KEY));
  assert.equal((await mine()).running.step, 'Training');
  s.service.status = { ...s.service.status, last_train: { trained_at: 5, metrics: { 'hit@10': 0.2134 }, baselines: { old_mix: { 'hit@10': 0.05 } } } };
  await s.services.scheduler.idle();
  assert.deepEqual([(await mine()).lastRun.ok, (await mine()).lastRun.summary], [true, 'Next song in its top 10: 21.3% (by artist and genre alone: 5.0%)']);

  assert.equal(statusLine(null, 'ECONNREFUSED'), "Can't reach it: ECONNREFUSED");
  assert.equal(statusLine({ songs: 10, heard: 10, left: 0, paused: 'waiting for 01:00 (works 01:00 to 07:00)' }, null), 'Heard all 10 songs · Waiting for 01:00 (works 01:00 to 07:00)');
  assert.equal(statusLine({ songs: 10, heard: 10, left: 0, last_train: { skipped: 'too little listening so far (120 plays)', skipped_at: 1 } }, null),
    'Heard all 10 songs · Not picking what plays next yet: too little listening so far (120 plays)');
  assert.match(statusLine({ slopify_error: "can't reach Slopify" }, null), /set SLOPIFY_URL on the brain service/);
  s.services.plugins.stop();
});
