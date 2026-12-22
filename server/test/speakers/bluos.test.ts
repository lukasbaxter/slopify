import assert from 'node:assert/strict';
import test from 'node:test';
import { BluOSTransport, BridgeTransport } from '../../../plugins/speakers/bluos.ts';
import { bluosUnit, listen, SONG } from './fakes.ts';

test('BluOS: plays the file from the start with the song details, pauses, carries on, sets the volume', async (t) => {
  const f = await bluosUnit(t);
  const speaker = new BluOSTransport(f.speaker);
  await speaker.play(SONG, { title: 'Song', artist: 'Band', album: 'LP', artwork: 'http://192.0.2.1:8096/api/v1/art/x?size=640' }, 0);
  const play = new URL(`http://x${f.calls.find((c) => c.startsWith('/Play?'))}`).searchParams;
  assert.deepEqual([play.get('url'), play.get('title1'), play.get('title2'), play.get('title3')], [SONG, 'Song', 'Band', 'LP']);
  assert.ok(play.get('image')!.includes('/api/v1/art/x'));
  f.unit.secs = 12;
  assert.deepEqual(pick(await speaker.status()), { playing: true, state: 'play', position: 12, volume: 20 });
  await speaker.pause();
  assert.equal((await speaker.status()).playing, false);
  await speaker.resume();
  assert.equal(f.unit.state, 'play');
  await speaker.setVolume(41.4);
  assert.equal(f.unit.volume, 41);
  await speaker.stop();
  assert.deepEqual(f.calls.slice(-3), ['/Pause', '/Stop', '/Clear']);
});

test('BluOS: firmware before 4.16 gets no song details (they make the stream unseekable)', async (t) => {
  const f = await bluosUnit(t);
  f.unit.version = '3.20.45';
  await new BluOSTransport(f.speaker).play(SONG, { title: 'Song' }, 0);
  assert.equal(new URL(`http://x${f.calls.find((c) => c.startsWith('/Play?'))}`).searchParams.has('title1'), false);
});

test('BluOS: starting part-way in is play muted, seek, unmute; a seek lands where it was asked', async (t) => {
  const f = await bluosUnit(t);
  const speaker = new BluOSTransport(f.speaker);
  await speaker.play(SONG, {}, 60);
  const order = f.calls.filter((c) => /^\/(Volume\?mute|Play)/.test(c)).map((c) => c.replace(/\?url=.*/, '?url'));
  assert.deepEqual(order, ['/Volume?mute=1', '/Play?url', '/Play?seek=60', '/Volume?mute=0']);
  assert.deepEqual([f.unit.secs, f.unit.mute], [60, 0]);
  assert.equal((await speaker.seek(95.4)).position, 95);
});

test("BluOS: a grouped speaker reports its own volume, not the group's 0; none at all is unknown, not 0", async (t) => {
  const f = await bluosUnit(t);
  const speaker = new BluOSTransport(f.speaker);
  f.unit.groupName = 'Hall + 3';
  f.unit.volume = 11;
  assert.equal((await speaker.status()).volume, 11);
  const reads = f.calls.filter((c) => c === '/Volume').length;
  await speaker.status();
  assert.equal(f.calls.filter((c) => c === '/Volume').length, reads); // kept between the four polls a second
  f.unit.groupName = '';
  f.unit.volume = -1;
  assert.equal((await new BluOSTransport(f.speaker).status()).volume, null);
});

test('BluOS: the stream running out reads as ended; who follows whom is read and changed', async (t) => {
  const f = await bluosUnit(t);
  const speaker = new BluOSTransport(f.speaker);
  await speaker.play(SONG, {}, 0);
  Object.assign(f.unit, { state: 'stop', secs: 179, totlen: 180 });
  assert.equal((await speaker.status()).ended, true);
  await speaker.addSlave('192.0.2.31', 11000);
  await speaker.addSlave('192.0.2.32', 11000);
  assert.deepEqual((await speaker.sync()).slaves.map((s) => s.host), ['192.0.2.31', '192.0.2.32']);
  // A leader forming its group anew keeps the members it has.
  await speaker.standAlone(new Set(['192.0.2.31:11000']));
  assert.deepEqual(f.unit.slaves.map((s) => s.host), ['192.0.2.31']);
});

/** A slopify-speaker/1 device. */
async function ownSpeaker(t: test.TestContext) {
  const unit: { status: Record<string, unknown> } = { status: { state: 'idle' } };
  const f = await listen(t, (url) => JSON.stringify(
    url.pathname === '/info' ? { api: 'slopify-speaker/1', id: 'AA:BB', name: 'Soundbar', model: 'Bridge', formats: ['mp3'], maxKbps: 128 }
      : url.pathname === '/status' ? unit.status : { state: 'buffering' }));
  const speaker = new BridgeTransport({ id: 'bridge:aa:bb', kind: 'bridge', name: 'Soundbar', model: 'Bridge', host: '127.0.0.1', port: f.port });
  const lastPlay = () => new URL(`http://x${f.calls.filter((c) => c.startsWith('/play')).pop()}`).searchParams;
  return { f, unit, speaker, lastPlay };
}

test("an own speaker: gets the server's MP3 at the bitrate it asked for; a seek plays the same stream from the new point", async (t) => {
  const s = await ownSpeaker(t);
  await s.speaker.play(SONG, {}, 12.5);
  assert.equal(s.lastPlay().get('startAt'), '12.5');
  const u = new URL(s.lastPlay().get('url')!);
  assert.deepEqual([u.pathname, u.searchParams.get('t'), u.searchParams.get('bitrate')], ['/api/v1/stream/abc/mp3', 't0k', '128000']);
  await s.speaker.seek(61);
  assert.equal(s.lastPlay().get('startAt'), '61');
  await s.speaker.pause();
  await s.speaker.resume();
  await s.speaker.setVolume(55);
  assert.deepEqual(s.f.calls.slice(-3), ['/pause', '/resume', '/volume?level=55']);
  await assert.rejects(s.speaker.play(SONG.replace('http:', 'https:')), /http:\/\//);
});

test('an own speaker: our stream reads as ours, a pushed one as another app, the end as ended, three missed polls as gone', async (t) => {
  const s = await ownSpeaker(t);
  s.unit.status = { state: 'playing', position: 30.2, volume: 55, ended: false, source: 'url', url: SONG };
  assert.deepEqual(pick(await s.speaker.status()), { playing: true, state: 'PLAYING', position: 30.2, volume: 55 });
  s.unit.status = { state: 'stream', position: 0, volume: 55, source: 'Bluetooth' };
  const taken = await s.speaker.status();
  assert.deepEqual([taken.state, taken.serviceName, taken.streamUrl], ['stream', 'Bluetooth', 'bridge-source:Bluetooth']);
  s.unit.status = { state: 'idle', position: 200, ended: true };
  assert.deepEqual([(await s.speaker.status()).state, (await s.speaker.status()).ended], ['IDLE', true]);
  s.f.down = true;
  await assert.rejects(s.speaker.status());
  await assert.rejects(s.speaker.status());
  assert.equal((await s.speaker.status()).gone, true);
});

const pick = (s: { playing: boolean; state: string | null; position: number; volume: number | null }) => ({ playing: s.playing, state: s.state, position: s.position, volume: s.volume });
