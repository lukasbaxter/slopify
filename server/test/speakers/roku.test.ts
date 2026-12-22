import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRokuInfo, PLAY_ON_ROKU, RokuTransport } from '../../../plugins/speakers/roku.ts';
import { listen, SONG } from './fakes.ts';

/** A Roku as ECP shows it: an app in front, a media player state. */
async function roku(t: test.TestContext) {
  const tv = { state: 'none', position: 0, duration: 200_000, app: { id: PLAY_ON_ROKU, name: 'Play on Roku' }, refuse: false };
  const f = await listen(t, (url, req) => {
    if (url.pathname === '/query/media-player') return `<?xml version="1.0"?><player error="false" state="${tv.state}"><plugin id="${tv.app.id}" name="${tv.app.name}"/><format audio="mp3"/><position>${tv.position} ms</position><duration>${tv.duration} ms</duration></player>`;
    if (url.pathname === '/query/active-app') return `<?xml version="1.0"?><active-app><app id="${tv.app.id}" type="appl" version="1.0">${tv.app.name}</app></active-app>`;
    if (req.method === 'POST' && tv.refuse) return { status: 403 };
    if (url.pathname.startsWith('/launch/')) { tv.state = 'play'; tv.position = 0; }
    if (url.pathname === '/keypress/Play') tv.state = tv.state === 'play' ? 'pause' : 'play';
    return '';
  });
  const speaker = new RokuTransport({ id: 'roku:x', kind: 'roku', name: 'Lounge Roku', model: 'Roku Ultra', host: '127.0.0.1', port: f.port });
  const launched = () => new URL(`http://x${f.calls.filter((c) => c.includes('/launch/')).pop()!.slice(5)}`).searchParams;
  return { f, tv, speaker, launched };
}

test("Roku: plays through Play on Roku with the server's MP3 and the song details", async (t) => {
  const r = await roku(t);
  await r.speaker.play(SONG, { title: 'Song é', artist: 'Band', artwork: 'http://192.0.2.1:8096/api/v1/art/a?size=640' }, 0);
  assert.ok(r.f.calls.some((c) => c.startsWith(`POST /launch/${PLAY_ON_ROKU}?`)));
  const q = r.launched();
  assert.deepEqual([q.get('t'), q.get('songName'), q.get('artistName'), q.get('songFormat')], ['a', 'Song é', 'Band', 'mp3']);
  assert.ok(q.get('albumArtUrl')!.includes('/api/v1/art/a'));
  const u = new URL(q.get('u')!);
  assert.deepEqual([u.pathname, u.searchParams.get('t'), u.searchParams.get('startAt')], ['/api/v1/stream/abc/track.mp3', 't0k', null]);
});

test('Roku: a seek is a new launch from that point, and the clock counts from it; position and length are in seconds', async (t) => {
  const r = await roku(t);
  await r.speaker.play(SONG, {}, 0);
  r.tv.position = 12_345;
  const s = await r.speaker.status();
  assert.deepEqual([s.playing, s.duration, s.volume], [true, 200, null]);
  assert.ok(Math.abs(s.position - 12.345) < 1e-9);
  await r.speaker.seek(61.7);
  assert.equal(new URL(r.launched().get('u')!).searchParams.get('startAt'), '61');
  r.tv.position = 2000;
  assert.equal((await r.speaker.status()).position, 63);
});

test('Roku: play and pause are one key, pressed only when the state is the other one', async (t) => {
  const r = await roku(t);
  await r.speaker.play(SONG, {}, 0);
  const presses = () => r.f.calls.filter((c) => c.includes('/keypress/Play')).length;
  await r.speaker.resume();
  assert.equal(presses(), 0);
  await r.speaker.pause();
  await r.speaker.pause();
  assert.deepEqual([presses(), r.tv.state, (await r.speaker.status()).state], [1, 'pause', 'PAUSED']);
  await r.speaker.resume();
  assert.deepEqual([presses(), r.tv.state], [2, 'play']);
});

test('Roku: the end of our song, another app in front, and leaving the player only when it is ours', async (t) => {
  const r = await roku(t);
  await r.speaker.stop();
  assert.deepEqual(r.f.calls, []); // never played: nothing touched
  await r.speaker.play(SONG, {}, 0);
  await r.speaker.status();
  r.tv.state = 'close';
  assert.equal((await r.speaker.status()).ended, true);
  r.tv.app = { id: '12', name: 'Netflix' };
  const s = await r.speaker.status();
  assert.deepEqual([s.state, s.serviceName, s.streamUrl], ['stream', 'Netflix', 'roku-app:12']);
  await r.speaker.stop();
  assert.equal((r.f.calls as string[]).some((c) => c.includes('/keypress/Back')), false);
});

test('Roku: one that refuses commands says which setting to turn on; device-info gives the name people chose', async (t) => {
  const r = await roku(t);
  r.tv.refuse = true;
  await assert.rejects(r.speaker.play(SONG, {}, 0), /Control by mobile apps/);
  assert.deepEqual(
    parseRokuInfo('<device-info><udn>29600009-1234</udn><vendor-name>TCL</vendor-name><model-name>55R635</model-name><user-device-name>Lounge TV</user-device-name></device-info>'),
    { udn: '29600009-1234', name: 'Lounge TV', model: 'Roku TCL 55R635' });
  assert.equal(parseRokuInfo('<device-info><udn>u</udn><vendor-name>Roku</vendor-name><model-name>Roku Ultra</model-name></device-info>')?.model, 'Roku Ultra');
  assert.equal(parseRokuInfo('<device-info></device-info>'), null);
});
