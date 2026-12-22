import assert from 'node:assert/strict';
import test from 'node:test';
import speakers from '../../../plugins/speakers/plugin.ts';
import { parseGroups } from '../../../plugins/speakers/speakers.ts';
import { testServer } from '../helpers.ts';
import { bluosUnit, renderer } from './fakes.ts';

const laptop = { id: 'web-1', name: 'Laptop', kind: 'web', canPlay: true };
const HOME = 'http://192.0.2.1:8096';

async function until(what: string, check: () => unknown | Promise<unknown>, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`waited ${ms} ms for: ${what}`);
}

/**
 * The real plugin in a real server, with an album of two songs. Nothing is
 * looked for on the network: the speakers are the pretend ones, named by address.
 */
async function setup(t: test.TestContext, manual: string[], values: Record<string, string | boolean> = {}) {
  const s = await testServer();
  for (const [i, title] of ['a', 'b'].entries()) s.music.add(`Band/LP/0${i + 1} ${title}.mp3`, { artists: ['Band'], albumArtist: 'Band', album: 'LP', title, trackNo: i + 1 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const albumId = s.services.db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'LP'")!.id;
  await s.services.plugins.add(speakers);
  t.after(() => s.services.outputs.close());
  await s.services.plugins.configure('speakers', { enabled: true, values: { discover: false, address: HOME, manual: manual.join(', '), ...values } });
  const ok = async (method: string, path: string, body?: unknown, from?: { id: string }) => {
    const res = await s.call(method, path, { token, ...(body !== undefined && { body }), ...(from && { headers: { 'x-device-id': from.id } }) });
    assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const look = async () => (await s.services.plugins.act('speakers', 'look', {})).message;
  const devices = async () => (await ok('GET', '/session/devices')).map((d: any) => `${d.name} (${d.kind}, ${d.model}, ${d.volume})`);
  return { ...s, token, albumId, ok, look, devices, idOf: async (name: string) => (await ok('GET', '/session/devices')).find((d: any) => d.name === name).id as string };
}

test('speaker groups are written as names with + between them', () => {
  assert.deepEqual(parseGroups('Kitchen + Dining;  Bedroom+Bathroom + Hall\nAlone; '), [['kitchen', 'dining'], ['bedroom', 'bathroom', 'hall']]);
});

test('a BluOS speaker named by address: listed for the account, played on, steered and followed by the session', async (t) => {
  const hall = await bluosUnit(t, 'Hall');
  const s = await setup(t, [`127.0.0.1:${hall.port}`]);
  assert.match(await s.look(), /^1 found: Hall \(BluOS, BluOS\)$/);
  await until('its volume', async () => (await s.devices())[0] === 'Hall (speaker, BluOS, 20)');
  const id = await s.idOf('Hall');

  let session = await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, deviceId: id });
  assert.deepEqual([session.device.id, session.playing, session.current.track.title], [id, true, 'a']);
  await until('the song on the speaker', () => hall.unit.state === 'play');
  // The speaker was handed an address on the home network that plays without signing in.
  const stream = new URL(hall.unit.streamUrl);
  assert.equal(stream.origin, HOME);
  assert.equal((await s.app.inject({ method: 'GET', url: stream.pathname + stream.search })).statusCode, 200);
  const play = new URL(`http://x${hall.calls.find((c) => c.startsWith('/Play?url'))}`).searchParams;
  assert.deepEqual([play.get('title1'), play.get('title2'), play.get('title3')], ['a', 'Band', 'LP']);

  // Its own clock is the session's.
  hall.unit.secs = 42;
  await until('the position', async () => Math.abs((await s.ok('GET', '/session')).positionMs - 43_000) < 2500);
  await s.ok('POST', '/session/pause');
  await until('the pause', () => hall.unit.state === 'pause');
  await s.ok('POST', '/session/resume');
  await until('playing again', () => hall.unit.state === 'play');
  await s.ok('POST', '/session/seek', { positionMs: 100_000 });
  await until('the seek', () => hall.unit.secs === 100);
  await s.ok('POST', `/session/devices/${encodeURIComponent(id)}/volume`, { level: 35 });
  await until('the volume', () => hall.unit.volume === 35);

  // The song runs out on the speaker: the next one is put on.
  hall.unit.secs = 178;
  await until('the end being near', async () => (await s.ok('GET', '/session')).positionMs > 170_000);
  Object.assign(hall.unit, { state: 'stop', secs: 0 });
  await until('the next song', async () => (await s.ok('GET', '/session')).current.track.title === 'b' && hall.unit.state === 'play');
  assert.notEqual(hall.unit.streamUrl, stream.toString());

  // Moved to the laptop: the speaker goes quiet.
  await s.ok('POST', '/session/report', { device: laptop, entryId: null, positionMs: 0, playing: false });
  session = await s.ok('POST', '/session/transfer', { deviceId: laptop.id });
  assert.equal(session.device.id, laptop.id);
  await until('the speaker being stopped', () => hall.unit.state === 'stop');
});

test('a speaker that is unplugged: the session stops where it was, the speaker leaves the list, and play carries on on the device that asks', async (t) => {
  const hall = await bluosUnit(t, 'Hall');
  const s = await setup(t, [`127.0.0.1:${hall.port}`]);
  await s.look();
  const id = await s.idOf('Hall');
  await s.ok('POST', '/session/report', { device: laptop, entryId: null, positionMs: 0, playing: false });
  await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, deviceId: id });
  await until('the song on the speaker', () => hall.unit.state === 'play');
  hall.unit.secs = 30;
  await until('the position', async () => (await s.ok('GET', '/session')).positionMs > 25_000);

  hall.unplug();
  await until('the session noticing', async () => !(await s.ok('GET', '/session')).playing);
  let session = await s.ok('GET', '/session');
  assert.ok(session.positionMs > 25_000 && session.positionMs < 40_000);
  // Two rounds of looking without an answer: off the list.
  await s.look();
  assert.match(await s.look(), /^No speakers were found/);
  assert.deepEqual(await s.devices(), ['Laptop (web, undefined, undefined)']);
  session = await s.ok('POST', '/session/resume', undefined, laptop);
  assert.deepEqual([session.playing, session.device.id, session.current.track.title], [true, laptop.id, 'a']);
});

test('a Sonos named by address is played on through DLNA; switching DLNA off takes it off the list', async (t) => {
  const sonos = await renderer(t);
  const s = await setup(t, [`${sonos.base}/xml/device_description.xml`]);
  assert.match(await s.look(), /Kitchen \(Sonos One, DLNA\)/);
  const id = await s.idOf('Kitchen');
  await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, deviceId: id });
  await until('the song on the speaker', () => sonos.r.state === 'PLAYING');
  const stream = new URL(sonos.r.uri);
  assert.deepEqual([stream.origin, /\/api\/v1\/stream\/[^/]+\/track\.mp3$/.test(stream.pathname)], [HOME, true]);
  assert.equal((await s.app.inject({ method: 'GET', url: stream.pathname + stream.search })).statusCode, 200);
  await s.ok('POST', '/session/pause');
  await until('the pause', () => sonos.r.state === 'PAUSED_PLAYBACK');

  // The plugin is set up anew: the speaker that played our song is stopped, and DLNA is off now.
  await s.services.plugins.configure('speakers', { values: { upnp: false } });
  assert.equal(sonos.r.state, 'STOPPED');
  assert.match(await s.look(), /^No speakers were found/);
  assert.deepEqual(await s.devices(), []);
});

test('BluOS speakers in a group play together, and the group shows on each of them', async (t) => {
  const hall = await bluosUnit(t, 'Hall');
  const stairs = await bluosUnit(t, 'Stairs');
  const s = await setup(t, [`127.0.0.1:${hall.port}`, `127.0.0.1:${stairs.port}`], { groups: 'Hall + Stairs', otherGroups: 'keep' });
  await s.look();
  await until('both speakers', async () => (await s.devices()).length === 2);
  assert.deepEqual((await s.devices()).map((d: string) => d.replace(/, \w+\)$/, ')')), ['Hall (speaker, BluOS, with Stairs)', 'Stairs (speaker, BluOS, with Hall)']);
  await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, deviceId: await s.idOf('Hall') });
  await until('the group', () => hall.unit.state === 'play' && hall.unit.slaves.length === 1);
  assert.deepEqual(hall.unit.slaves, [{ host: '127.0.0.1', port: stairs.port }]);
  // The other one picked by itself: it leaves the group and plays.
  await s.ok('POST', '/session/transfer', { deviceId: await s.idOf('Stairs') });
  await until('the move', () => stairs.unit.state === 'play' && hall.unit.state === 'stop');
});

test('the address speakers fetch from must be plain http', async (t) => {
  const s = await testServer();
  await s.services.plugins.add(speakers);
  t.after(() => s.services.outputs.close());
  await s.services.plugins.configure('speakers', { enabled: true, values: { discover: false, address: 'https://music.example' } });
  assert.match(s.services.plugins.list().find((p) => p.id === 'speakers')!.error ?? '', /speakers cannot fetch https/);
});

test('what a plugin keeps for itself (a pairing key) survives its settings being changed, and is not among them', async () => {
  const s = await testServer();
  let host: Parameters<typeof speakers.setup>[0] | null = null;
  await s.services.plugins.add({
    id: 'keeper', name: 'Keeper', description: 'For the test.', version: '1.0.0', enabledByDefault: true,
    settings: [{ key: 'colour', label: 'Colour', type: 'text', default: '' }],
    setup: (h) => { host = h; return {}; },
  });
  assert.equal(host!.keep('key'), null);
  assert.equal(host!.keep('key', 'abc'), 'abc');
  await s.services.plugins.configure('keeper', { values: { colour: 'red' } });
  assert.deepEqual([host!.keep('key'), host!.setting('colour')], ['abc', 'red']);
  assert.deepEqual(s.services.plugins.list().find((p) => p.id === 'keeper')!.settings.map((x) => x.key), ['colour']);
  assert.equal(host!.keep('key', null), null);
  assert.equal(host!.keep('key'), null);
});
