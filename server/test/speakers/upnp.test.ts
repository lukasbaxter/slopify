import assert from 'node:assert/strict';
import test from 'node:test';
import { didl, parseHms, UpnpTransport } from '../../../plugins/speakers/upnp.ts';
import { renderer, SONG } from './fakes.ts';

test('DIDL: non-ASCII as numeric entities (HEOS mangles UTF-8), the length as h:mm:ss', () => {
  const x = didl('http://h/api/v1/stream/a/track.flac?t=t&x=1', { title: 'Café <Live>', artist: 'Sigur Rós', album: 'Ágætis byrjun', artwork: 'http://h/api/v1/art/a' }, 'audio/flac', 3725);
  assert.ok(x.includes('Caf&#233; &lt;Live&gt;'));
  assert.ok(x.includes('Sigur R&#243;s'));
  assert.ok(x.includes('duration="01:02:05"'));
  assert.ok(x.includes('http-get:*:audio/flac:'));
  assert.ok(x.includes('t=t&amp;x=1'));
  assert.equal([...x].some((c) => c.charCodeAt(0) > 127), false);
  assert.deepEqual([parseHms('0:01:05'), parseHms('00:00:30.500'), parseHms('NOT_IMPLEMENTED'), parseHms(null)], [65, 30.5, 0, 0]);
});

test('a renderer (Sonos): stop, load, play; the file itself when the renderer takes its type', async (t) => {
  const f = await renderer(t);
  await new UpnpTransport(f.speaker).play(SONG, { title: 'A', contentType: 'audio/flac', duration: 180 }, 0);
  assert.deepEqual(f.names(), ['GetProtocolInfo', 'Stop', 'SetAVTransportURI', 'Play']);
  assert.equal(new URL(f.r.uri).pathname, '/api/v1/stream/abc/track.flac');
  assert.equal(new URL(f.r.uri).searchParams.get('t'), 't0k');
  assert.ok(f.r.actions[2]!.body.includes('&lt;dc:title&gt;A&lt;/dc:title&gt;'));
});

test("a renderer: the server's MP3 when it does not take the type, and a seek is then a new stream from there", async (t) => {
  const f = await renderer(t);
  f.r.sink = 'http-get:*:audio/mpeg:*';
  const speaker = new UpnpTransport(f.speaker);
  await speaker.play(SONG, { contentType: 'audio/ogg', duration: 180 }, 0);
  assert.equal(new URL(f.r.uri).pathname, '/api/v1/stream/abc/track.mp3');
  assert.equal(new URL(f.r.uri).searchParams.get('bitrate'), '320000');
  await speaker.seek(42);
  assert.equal(new URL(f.r.uri).searchParams.get('startAt'), '42');
  assert.equal(f.names().includes('Seek'), false);
  f.r.rel = '0:00:03';
  assert.equal((await speaker.status()).position, 45); // the MP3 counts from where it started
});

test('a renderer: seeks in the file itself with REL_TIME, starts part-way in, and falls back to a new stream when it refuses', async (t) => {
  const f = await renderer(t);
  const speaker = new UpnpTransport(f.speaker);
  await speaker.play(SONG, { contentType: 'audio/flac' }, 0);
  await speaker.seek(75);
  assert.ok(f.r.actions.find((a) => a.action === 'Seek')!.body.includes('<Target>00:01:15</Target>'));
  // Started part-way in: the seek waits until the renderer has the stream open.
  f.r.actions.length = 0;
  await speaker.play(SONG, { contentType: 'audio/flac' }, 30);
  assert.deepEqual(f.names().filter((a) => a !== 'GetTransportInfo'), ['Stop', 'SetAVTransportURI', 'Play', 'Seek']);
  f.r.refuseSeek = true;
  await speaker.seek(90);
  assert.equal(new URL(f.r.uri).pathname, '/api/v1/stream/abc/track.mp3');
  assert.equal(new URL(f.r.uri).searchParams.get('startAt'), '90');
});

test('a renderer: pause, resume, volume; position, length and volume are read back; our stream finishing reads as ended', async (t) => {
  const f = await renderer(t);
  const speaker = new UpnpTransport(f.speaker);
  await speaker.play(SONG, { contentType: 'audio/flac' }, 0);
  f.r.rel = '0:00:10';
  assert.deepEqual(pick(await speaker.status()), { playing: true, state: 'PLAYING', position: 10, duration: 180, volume: 25, ended: false });
  await speaker.pause();
  assert.deepEqual([f.r.state, (await speaker.status()).state], ['PAUSED_PLAYBACK', 'PAUSED']);
  await speaker.resume();
  assert.equal((await speaker.status()).playing, true);
  await speaker.setVolume(140);
  assert.equal(f.r.volume, 100);
  assert.equal((await speaker.status()).volume, 100);
  f.r.state = 'STOPPED';
  assert.equal((await speaker.status()).ended, true);
  assert.equal((await speaker.status()).ended, false); // said once
});

test('a renderer: another source on it (Spotify on a Sonos) reads as taken, and stop never touches one we did not play on', async (t) => {
  const f = await renderer(t);
  const speaker = new UpnpTransport(f.speaker);
  await speaker.stop();
  assert.deepEqual(f.names(), []);
  f.r.uri = 'x-sonos-spotify:spotify%3atrack%3a123?sid=9&flags=8224&sn=1';
  f.r.state = 'PLAYING';
  const s = await speaker.status();
  assert.deepEqual([s.state, s.serviceName], ['stream', 'Spotify']);
});

test('a renderer: https cannot be fetched, and one that stops answering is gone after three polls', async (t) => {
  const f = await renderer(t);
  const speaker = new UpnpTransport(f.speaker);
  await assert.rejects(speaker.play(SONG.replace('http:', 'https:')), /http:\/\//);
  f.down = true;
  await assert.rejects(speaker.status());
  await assert.rejects(speaker.status());
  assert.equal((await speaker.status()).gone, true);
});

const pick = (s: { playing: boolean; state: string | null; position: number; duration: number; volume: number | null; ended?: boolean }) =>
  ({ playing: s.playing, state: s.state, position: s.position, duration: s.duration, volume: s.volume, ended: s.ended });
