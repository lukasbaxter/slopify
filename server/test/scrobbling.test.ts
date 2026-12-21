import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/core/config.ts';
import type { Fetch } from '../src/user/scrobbling.ts';
import { testServer } from './helpers.ts';

const MINUTE = 60_000;

/** Stands in for Last.fm and a ListenBrainz server; keeps what it was sent. */
function services() {
  const state = {
    calls: [] as { url: string; method: string; body: any; auth: string | undefined }[],
    lastfmAllowed: false,
    lastfmError: null as number | null,
    lbStatus: 200,
    down: false,
  };
  const answer = (status: number, body: unknown) => ({ status, json: async () => body });
  const fetch: Fetch = async (url, init) => {
    if (state.down) throw new Error('getaddrinfo ENOTFOUND');
    const u = new URL(url);
    const lastfm = u.hostname === 'ws.audioscrobbler.com';
    const body = lastfm
      ? Object.fromEntries(init.method === 'POST' ? new URLSearchParams(init.body) : u.searchParams)
      : init.body ? JSON.parse(init.body) : null;
    state.calls.push({ url: `${u.origin}${u.pathname}`, method: init.method, body, auth: init.headers?.authorization });
    if (lastfm) {
      if (state.lastfmError) return answer(200, { error: state.lastfmError, message: 'refused' });
      if (body.method === 'auth.getToken') return answer(200, { token: 'tok-1' });
      if (body.method === 'auth.getSession') return state.lastfmAllowed ? answer(200, { session: { key: 'sk-1', name: 'lukas-fm' } }) : answer(403, { error: 14, message: 'not authorized' });
      return answer(200, { scrobbles: { '@attr': { accepted: 1, ignored: 0 } } });
    }
    if (u.pathname.endsWith('/validate-token')) return init.headers?.authorization === 'Token good' ? answer(200, { valid: true, user_name: 'lukas-lb' }) : answer(200, { valid: false });
    return answer(state.lbStatus, {});
  };
  return { state, fetch };
}

async function setup(config = { lastfmApiKey: 'key', lastfmApiSecret: 'secret', listenbrainzUrl: 'https://lb.example/1' }) {
  const fake = services();
  const s = await testServer(config, { fetch: fake.fetch });
  s.music.add('Band/LP/01 Long.mp3', { artists: ['Band', 'Guest'], album: 'LP', title: 'Long', durationMs: 300_000 });
  s.music.add('Band/LP/02 Jingle.mp3', { artists: ['Band'], album: 'LP', title: 'Jingle', durationMs: 20_000 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const api = (method: string, p: string, body?: unknown) => s.call(method, p, { token, ...(body !== undefined && { body }) });
  const play = (title: string, listenedMs?: number) =>
    api('POST', '/plays', { trackId: id(title), picked: true, ...(listenedMs !== undefined && { listenedMs }) });
  const sent = (what: string) => fake.state.calls.filter((c) => (c.body?.method ?? c.url).includes(what));
  return { ...s, ...fake, token, id, api, play, sent };
}

test('nothing is set up: the services are not offered', async () => {
  const s = await setup({ lastfmApiKey: '', lastfmApiSecret: '', listenbrainzUrl: '' });
  assert.deepEqual((await s.api('GET', '/scrobbling')).body, {
    lastfm: { available: false, username: null }, listenbrainz: { available: false, connected: false, username: null }, waiting: 0,
  });
  assert.equal((await s.api('POST', '/scrobbling/lastfm/start')).status, 503);
  assert.equal((await s.api('PUT', '/scrobbling/listenbrainz', { token: 'x' })).status, 503);
  await s.play('Long');
  await s.services.scrobbling.flush();
  assert.equal(s.state.calls.length, 0);
});

test('Last.fm: linking in two steps, then plays are sent, signed', async () => {
  const s = await setup();
  const start = await s.api('POST', '/scrobbling/lastfm/start');
  assert.equal(start.body.url, 'https://www.last.fm/api/auth/?api_key=key&token=tok-1');
  // Not allowed on the Last.fm page yet.
  assert.equal((await s.api('POST', '/scrobbling/lastfm/finish')).status, 409);
  s.state.lastfmAllowed = true;
  const done = await s.api('POST', '/scrobbling/lastfm/finish');
  assert.deepEqual(done.body.lastfm, { available: true, username: 'lukas-fm' });
  assert.equal((await s.api('POST', '/scrobbling/lastfm/finish')).status, 409, 'a token links once');

  await s.play('Long');
  await s.services.scrobbling.flush();
  const [call] = s.sent('track.scrobble');
  assert.equal(call!.method, 'POST');
  const { api_sig, format: _format, ...fields } = call!.body as Record<string, string>;
  assert.deepEqual(fields, {
    method: 'track.scrobble', api_key: 'key', sk: 'sk-1', artist: 'Band', track: 'Long', album: 'LP',
    timestamp: String(Math.floor(s.clock.now / 1000)), duration: '300',
  });
  const sent: Record<string, string> = fields;
  const signed = Object.keys(sent).sort().map((k) => k + sent[k]).join('') + 'secret';
  assert.equal(api_sig, crypto.createHash('md5').update(signed).digest('hex'));
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 0);

  // Last.fm says the link is gone: it is removed here, and nothing more is tried.
  s.state.lastfmError = 9;
  s.clock.now += 10 * MINUTE;
  await s.play('Long');
  await s.services.scrobbling.flush();
  assert.deepEqual((await s.api('GET', '/scrobbling')).body.lastfm, { available: true, username: null });
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 0);
});

test('ListenBrainz (Koito, Maloja): the token is checked, plays are sent', async () => {
  const s = await setup();
  assert.equal((await s.api('PUT', '/scrobbling/listenbrainz', { token: 'bad' })).status, 400);
  assert.equal((await s.api('PUT', '/scrobbling/listenbrainz', { token: 'two\nlines' })).status, 400);
  const linked = await s.api('PUT', '/scrobbling/listenbrainz', { token: ' good ' });
  assert.deepEqual(linked.body.listenbrainz, { available: true, connected: true, username: 'lukas-lb' });

  await s.play('Long');
  await s.services.scrobbling.flush();
  const [call] = s.sent('submit-listens');
  assert.equal(call!.url, 'https://lb.example/1/submit-listens');
  assert.equal(call!.auth, 'Token good');
  assert.equal(call!.body.listen_type, 'single');
  const listen = call!.body.payload[0];
  assert.equal(listen.listened_at, Math.floor(s.clock.now / 1000));
  assert.deepEqual([listen.track_metadata.artist_name, listen.track_metadata.track_name, listen.track_metadata.release_name], ['Band', 'Long', 'LP']);
  assert.equal(listen.track_metadata.additional_info.duration_ms, 300_000);

  assert.equal((await s.api('DELETE', '/scrobbling/listenbrainz')).body.listenbrainz.connected, false);
  s.clock.now += 10 * MINUTE;
  await s.play('Long');
  await s.services.scrobbling.flush();
  assert.equal(s.sent('submit-listens').length, 1);
});

test('only what was really listened to is sent: half the song or four minutes; never a short clip', async () => {
  const s = await setup();
  await s.api('PUT', '/scrobbling/listenbrainz', { token: 'good' });
  await s.play('Jingle', 20_000);
  await s.play('Long', 40_000);
  await s.services.scrobbling.flush();
  assert.equal(s.sent('submit-listens').length, 0);
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 1, 'the song may still be playing');

  // The listening time grows as the song plays on (the play session updates it).
  s.services.db.run('UPDATE plays SET listened_ms = 160000 WHERE track_id = ?', s.id('Long'));
  s.clock.now += 2 * MINUTE;
  await s.services.scrobbling.flush();
  assert.equal(s.sent('submit-listens').length, 1);

  // One that never got far enough is dropped once the song must be long over.
  s.clock.now += 10 * MINUTE;
  await s.play('Long', 40_000);
  s.clock.now += 61 * MINUTE;
  await s.services.scrobbling.flush();
  assert.equal(s.sent('submit-listens').length, 1);
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 0);
});

test('an outage loses nothing: plays wait and are sent later, in order', async () => {
  const s = await setup();
  await s.api('PUT', '/scrobbling/listenbrainz', { token: 'good' });
  s.state.down = true;
  await s.play('Long');
  await s.services.scrobbling.flush();
  s.clock.now += 10 * MINUTE;
  await s.play('Long');
  await s.services.scrobbling.flush();
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 2);
  assert.ok(s.logs.some((l) => l.includes('ENOTFOUND')));

  // Still down a moment later: it is not hammered.
  const tried = s.state.calls.length;
  s.clock.now += 30_000;
  await s.services.scrobbling.flush();
  assert.equal(s.state.calls.length, tried);

  s.state.down = false;
  s.clock.now += 30 * MINUTE;
  await s.services.scrobbling.flush();
  const times = s.sent('submit-listens').map((c) => c.body.payload[0].listened_at);
  assert.equal(times.length, 2);
  assert.ok(times[0] < times[1]);
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 0);

  // The server there answering with an error is an outage too.
  s.state.lbStatus = 503;
  s.clock.now += 10 * MINUTE;
  await s.play('Long');
  await s.services.scrobbling.flush();
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 1);
  // A token it no longer takes ends the link.
  s.state.lbStatus = 401;
  s.clock.now += 60 * MINUTE;
  await s.services.scrobbling.flush();
  assert.equal((await s.api('GET', '/scrobbling')).body.listenbrainz.connected, false);
});

test('plays made offline and handed in later are scrobbled; imports and very old ones are not', async () => {
  const s = await setup();
  await s.api('PUT', '/scrobbling/listenbrainz', { token: 'good' });
  // Three hours ago, on a plane.
  await s.api('POST', '/plays', { trackId: s.id('Long'), picked: true, at: s.clock.now - 3 * 3_600_000 });
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 1);
  // Three weeks ago: Last.fm would refuse it, so nobody is sent it.
  await s.api('POST', '/plays', { trackId: s.id('Long'), at: s.clock.now - 21 * 86_400_000 });
  // An import is history, not listening.
  await s.api('POST', '/plays', { trackId: s.id('Long'), at: s.clock.now - 7_200_000, client: 'import' });
  assert.equal((await s.api('GET', '/scrobbling')).body.waiting, 1);
});

test('a setting can come from a file, the way containers are handed secrets', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-secret-')), 'secret');
  fs.writeFileSync(file, 'from-a-file\n');
  const config = loadConfig({ LASTFM_API_SECRET_FILE: file, ADMIN_PASSWORD_FILE: file, LASTFM_API_KEY: ' plain ', LISTENBRAINZ_URL: 'https://lb.example/1/' });
  assert.deepEqual([config.lastfmApiSecret, config.adminPassword, config.lastfmApiKey, config.listenbrainzUrl], ['from-a-file', 'from-a-file', 'plain', 'https://lb.example/1']);
  // An address with a sign-in in it, or that is not http, is not used.
  assert.equal(loadConfig({ LISTENBRAINZ_URL: 'https://user:pw@lb.example/1' }).listenbrainzUrl, '');
  assert.equal(loadConfig({ LISTENBRAINZ_URL: 'file:///etc/passwd' }).listenbrainzUrl, '');
});
