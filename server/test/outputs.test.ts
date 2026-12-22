import assert from 'node:assert/strict';
import test from 'node:test';
import type { Output, OutputsHost, OutputSong, Plugin } from '../src/plugins/api.ts';
import { testServer } from './helpers.ts';

const laptop = { id: 'web-1', name: 'Laptop', kind: 'web', canPlay: true };
const kitchen: Output = { id: 'k1', name: 'Kitchen', kind: 'speaker', model: 'Test Speaker' };
const KITCHEN = 'fake:k1';

/** The server's turn: what it does after a change (telling the plugin, taking its answer) is done. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/**
 * A server with an album of three songs (a b c, three minutes each) and a
 * plugin with pretend speakers: it notes what it is told, and the test says
 * what the speaker answers.
 */
async function setup(outputs: Output[] = [kitchen]) {
  const s = await testServer();
  for (const [i, title] of ['a', 'b', 'c'].entries()) {
    s.music.add(`Band/LP/0${i + 1} ${title}.mp3`, { artists: ['Band'], albumArtist: 'Band', album: 'LP', title, trackNo: i + 1 });
  }
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const albumId = s.services.db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'LP'")!.id;
  const told: string[] = [];
  const songs: OutputSong[] = [];
  const fake = { host: null as OutputsHost | null, failing: false, closed: 0 };
  const plugin: Plugin = {
    id: 'fake', name: 'Fake speakers', description: 'For the tests.', version: '1.0.0', enabledByDefault: true,
    setup: () => ({
      outputs: (server) => {
        fake.host = server;
        server.announce(outputs);
        const say = async (what: string) => {
          if (fake.failing) throw new Error('it did not answer');
          told.push(what);
        };
        return {
          play: (id, song, positionMs) => (songs.push(song), say(`${id} play ${song.title} ${positionMs}`)),
          pause: (id) => say(`${id} pause`),
          resume: (id) => say(`${id} resume`),
          seek: (id, positionMs) => say(`${id} seek ${positionMs}`),
          stop: (id) => say(`${id} stop`),
          setVolume: (id, level) => say(`${id} volume ${level}`),
          close: async () => { fake.closed++; },
        };
      },
    }),
  };
  await s.services.plugins.add(plugin);
  const as = (who: string) => async (method: string, path: string, body?: unknown, from?: { id: string }) => {
    const res = await s.call(method, path, { token: who, ...(body !== undefined && { body }), ...(from && { headers: { 'x-device-id': from.id } }) });
    assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(res.body)}`);
    await settle();
    return res.body;
  };
  const ok = as(token);
  const session = () => ok('GET', '/session');
  const playAlbum = (deviceId = KITCHEN) => ok('POST', '/session/play', { source: { kind: 'album', id: albumId }, deviceId });
  /** What the speaker says it is doing. */
  const says = async (state: Parameters<OutputsHost['report']>[1], id = 'k1') => {
    fake.host!.report(id, state);
    await settle();
  };
  return { ...s, token, albumId, told, songs, fake, ok, as, session, playAlbum, says };
}

test("a plugin's speaker is among every account's devices, and music is put on it like on any other", async () => {
  const s = await setup();
  assert.deepEqual(await s.ok('GET', '/session/devices'), [{ id: KITCHEN, name: 'Kitchen', kind: 'speaker', canPlay: true, active: false, model: 'Test Speaker', volume: null }]);
  assert.deepEqual((await s.ok('GET', '/plugins')).find((p: any) => p.id === 'fake').provides, ['outputs']);

  const session = await s.playAlbum();
  assert.deepEqual([session.device.id, session.device.online, session.playing, session.current.track.title], [KITCHEN, true, true, 'a']);
  assert.deepEqual(s.told, ['k1 play a 0']);
  // The song comes with what to show and where to fetch it: an address that works without signing in.
  const song = s.songs[0]!;
  assert.deepEqual([song.title, song.artist, song.album, song.durationMs, song.mime], ['a', 'Band', 'LP', 180_000, 'audio/mpeg']);
  assert.equal((await s.app.inject({ method: 'GET', url: song.stream })).statusCode, 200);
  assert.equal((await s.app.inject({ method: 'GET', url: song.stream.replace('?', '/track.flac?') })).statusCode, 200);
  assert.equal((await s.app.inject({ method: 'GET', url: song.stream.replace(/t=[^&]+/, 't=nope') })).statusCode, 401);
  // That sign-in is the account's to see, and one is kept, not one per song.
  await s.ok('POST', '/session/next');
  assert.deepEqual((await s.ok('GET', '/auth/devices')).filter((d: any) => d.kind === 'service').map((d: any) => d.name), ['Speakers']);
});

test('the session steers the speaker: pause, resume, seek, next, and only the last of a burst of skips', async () => {
  const s = await setup();
  await s.playAlbum();
  await s.says({ playing: true, positionMs: 20_000 });
  assert.ok(Math.abs((await s.session()).positionMs - 20_000) < 500);

  await s.ok('POST', '/session/pause');
  await s.ok('POST', '/session/resume');
  await s.ok('POST', '/session/seek', { positionMs: 90_000 });
  assert.deepEqual(s.told.slice(1), ['k1 pause', 'k1 resume', 'k1 seek 90000']);
  assert.equal((await s.session()).positionMs, 90_000);

  // Paused and moved: nothing is loaded until it is to play, and then from there.
  await s.ok('POST', '/session/pause');
  await s.ok('POST', '/session/seek', { positionMs: 30_000 });
  await s.ok('POST', '/session/resume');
  assert.deepEqual(s.told.slice(4), ['k1 pause', 'k1 stop', 'k1 play a 30000']);

  // Two skips before the speaker could take the first: it loads the song they land on.
  s.told.length = 0;
  await Promise.all([s.call('POST', '/session/next', { token: s.token }), s.call('POST', '/session/next', { token: s.token })]);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(s.told, ['k1 play c 0']);
  const session = await s.session();
  assert.deepEqual([session.current.track.title, session.playing, session.device.id], ['c', true, KITCHEN]);
});

test('a song that played out is followed by the next; after the last the session stops on it', async () => {
  const s = await setup();
  await s.ok('PATCH', '/prefs', { autoplay: false });
  await s.playAlbum();
  s.clock.now += 10_000;
  await s.says({ playing: true, positionMs: 179_000 });
  await s.says({ playing: false, positionMs: 180_000, ended: true });
  assert.deepEqual(s.told, ['k1 play a 0', 'k1 play b 0']);
  assert.deepEqual([(await s.session()).current.track.title, (await s.session()).playing], ['b', true]);
  // The song counts as heard to its end.
  assert.equal(s.services.db.get<{ reason: string }>('SELECT reason FROM play_events')?.reason, 'ended');

  await s.says({ playing: false, positionMs: 180_000, ended: true });
  await s.says({ playing: false, positionMs: 180_000, ended: true });
  const session = await s.session();
  assert.deepEqual([session.current.track.title, session.playing, session.positionMs], ['c', false, 0]);
  assert.deepEqual(s.told.slice(2), ['k1 play c 0']);

  // Repeat one: the same song again.
  await s.ok('POST', '/session/repeat', { repeat: 'one' });
  await s.ok('POST', '/session/resume');
  await s.says({ playing: false, positionMs: 180_000, ended: true });
  assert.deepEqual(s.told.slice(3), ['k1 play c 0', 'k1 play c 0']);
});

test('the sleep timer at the end of a song: the speaker is not given the next one', async () => {
  const s = await setup();
  await s.playAlbum();
  await s.ok('POST', '/session/sleep', { sleep: { afterCurrent: true } });
  await s.says({ playing: false, positionMs: 180_000, ended: true });
  const session = await s.session();
  assert.deepEqual([session.current.track.title, session.playing, session.sleep], ['b', false, null]);
  assert.deepEqual(s.told, ['k1 play a 0']);
  await s.ok('POST', '/session/resume');
  assert.deepEqual(s.told, ['k1 play a 0', 'k1 play b 0']);
});

test('what is done on the speaker itself shows in the session; its volume is set through the server', async () => {
  const s = await setup();
  await s.playAlbum();
  // Paused with its own button.
  await s.says({ playing: false, positionMs: 42_000, volume: 30 });
  assert.deepEqual([(await s.session()).playing, (await s.session()).positionMs], [false, 42_000]);
  assert.equal((await s.ok('GET', '/session/devices'))[0].volume, 30);
  await s.ok('POST', '/session/resume');
  assert.equal(s.told.at(-1), 'k1 resume');

  const listed = await s.ok('POST', `/session/devices/${KITCHEN}/volume`, { level: 55 });
  assert.equal(s.told.at(-1), 'k1 volume 55');
  assert.equal(listed[0].volume, 55);
  assert.equal((await s.call('POST', '/session/devices/web-1/volume', { token: s.token, body: { level: 5 } })).status, 404);
  assert.equal((await s.call('POST', `/session/devices/${KITCHEN}/volume`, { token: s.token, body: { level: 500 } })).status, 400);
});

test('moving the music away makes the speaker quiet; moving it back plays from the same place', async () => {
  const s = await setup();
  await s.ok('POST', '/session/report', { device: laptop, entryId: null, positionMs: 0, playing: false });
  await s.playAlbum();
  await s.says({ playing: true, positionMs: 60_000 });
  await s.ok('POST', '/session/transfer', { deviceId: laptop.id });
  assert.equal(s.told.at(-1), 'k1 stop');
  // What it says after that is not the session's business any more.
  await s.says({ playing: false, positionMs: 0 });
  assert.equal((await s.session()).device.id, laptop.id);

  await s.ok('POST', '/session/report', { device: laptop, entryId: (await s.session()).current.id, positionMs: 75_000, playing: true, controlSeq: (await s.session()).controlSeq });
  await s.ok('POST', '/session/transfer', { deviceId: KITCHEN });
  assert.equal(s.told.at(-1), 'k1 play a 75000');
});

test('a speaker that goes away leaves the session paused where it was, and the music carries on elsewhere', async () => {
  const s = await setup();
  await s.ok('POST', '/session/report', { device: laptop, entryId: null, positionMs: 0, playing: false });
  await s.playAlbum();
  await s.says({ playing: true, positionMs: 50_000 });

  // Something else took it over, or it stopped answering: the plugin says it lost it.
  await s.says({ playing: false, positionMs: 51_000, lost: true });
  let session = await s.session();
  assert.deepEqual([session.playing, session.positionMs, session.device.id], [false, 51_000, KITCHEN]);
  assert.deepEqual(s.told, ['k1 play a 0']); // let go of, not stopped
  // Asked to play again, it is taken back, from there.
  await s.ok('POST', '/session/resume', undefined, laptop);
  assert.equal(s.told.at(-1), 'k1 play a 51000');
  await s.says({ playing: true, positionMs: 70_000 });

  // Gone from the network altogether.
  s.fake.host!.announce([]);
  await settle();
  session = await s.session();
  assert.deepEqual([session.playing, session.positionMs, session.device.online], [false, 70_000, false]);
  assert.deepEqual((await s.ok('GET', '/session/devices')).map((d: any) => d.id), [laptop.id]);
  assert.equal((await s.call('POST', '/session/transfer', { token: s.token, body: { deviceId: KITCHEN } })).status, 409);
  // Play now lands on the device that asks.
  session = await s.ok('POST', '/session/resume', undefined, laptop);
  assert.deepEqual([session.playing, session.device.id, session.current.track.title], [true, laptop.id, 'a']);

  // Back again: listed again, and nothing is played on it by itself.
  s.told.length = 0;
  s.fake.host!.announce([kitchen]);
  await settle();
  assert.deepEqual((await s.ok('GET', '/session/devices')).map((d: any) => d.id).sort(), [KITCHEN, laptop.id].sort());
  assert.deepEqual(s.told, []);
});

test('a speaker that does not take a song: the session does not claim it is playing', async () => {
  const s = await setup();
  s.fake.failing = true;
  const session = await s.playAlbum();
  assert.equal(session.playing, true); // as asked, for the moment
  assert.equal((await s.session()).playing, false);
  assert.ok(s.logs.some((l) => l.includes('Kitchen: it did not answer')));
  s.fake.failing = false;
  await s.ok('POST', '/session/resume');
  assert.deepEqual(s.told, ['k1 play a 0']);
});

test('one speaker, two accounts: whoever puts music on it last has it', async () => {
  const s = await setup();
  const made = await s.call('POST', '/users', { token: s.token, body: { name: 'sam' } });
  await s.services.accounts.setPassword(made.body.user.id, 'sams-password');
  const sam = s.as(await s.login('sam', 'sams-password'));
  await s.playAlbum();
  await s.says({ playing: true, positionMs: 33_000 });

  await sam('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, startIndex: 1, deviceId: KITCHEN });
  assert.equal(s.told.at(-1), 'k1 play b 0');
  assert.deepEqual([(await s.session()).playing, (await s.session()).positionMs], [false, 33_000]);
  assert.equal((await sam('GET', '/session')).playing, true);
  // The speaker now speaks for the one who has it.
  await s.says({ playing: true, positionMs: 10_000 });
  assert.ok(Math.abs((await sam('GET', '/session')).positionMs - 10_000) < 500);
  assert.equal((await s.session()).positionMs, 33_000);
  // The songs are fetched as the account playing them.
  assert.notEqual(new URL(s.songs[0]!.stream, 'http://x').searchParams.get('t')!.split('.')[0], new URL(s.songs[1]!.stream, 'http://x').searchParams.get('t')!.split('.')[0]);
});

test("no device of an account's own can pass for a speaker", async () => {
  const s = await setup();
  const res = await s.call('POST', '/session/report', { token: s.token, body: { device: { id: KITCHEN, name: 'Mine', kind: 'web', canPlay: true }, entryId: null, positionMs: 0, playing: false } });
  assert.equal(res.status, 400);
});

test('switching the plugin off takes its speakers away and leaves what played on them paused', async () => {
  const s = await setup();
  await s.playAlbum();
  await s.says({ playing: true, positionMs: 15_000 });
  await s.ok('PUT', '/plugins/fake', { enabled: false });
  assert.equal(s.fake.closed, 1);
  assert.deepEqual(await s.ok('GET', '/session/devices'), []);
  assert.deepEqual([(await s.session()).playing, (await s.session()).positionMs], [false, 15_000]);
  // On again: there again.
  await s.ok('PUT', '/plugins/fake', { enabled: true });
  assert.deepEqual((await s.ok('GET', '/session/devices')).map((d: any) => d.name), ['Kitchen']);
  await s.services.outputs.close();
  assert.equal(s.fake.closed, 2);
});
