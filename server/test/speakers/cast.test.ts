import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { castDeps, CastTransport, type CastClient, type CastPlayer } from '../../../plugins/speakers/cast.ts';
import { SONG } from './fakes.ts';

type Cb<T = unknown> = (err: Error | null, result?: T) => void;

/** A pretend Cast receiver in place of castv2-client: it notes what it is asked and answers from `media`. */
function receiver(t: test.TestContext) {
  const r = {
    asked: [] as string[], connects: [] as unknown[], launches: 0, closed: 0,
    media: { playerState: 'PLAYING', idleReason: undefined as string | undefined, currentTime: 0, mediaSessionId: 1, media: { duration: 180, contentId: SONG, metadata: { title: 'Song' } } },
    volume: { level: 0.3, muted: false }, loaded: null as { media: any; opts: any } | null,
    /** Requests are never answered, as with a receiver that went away. */
    silent: false, failOnce: null as string | null,
    player: null as (EventEmitter & CastPlayer) | null, client: null as (EventEmitter & CastClient) | null,
  };
  const answer = (what: string, cb: Cb<any>) => {
    r.asked.push(what);
    if (r.silent) return;
    if (r.failOnce) { const m = r.failOnce; r.failOnce = null; return cb(new Error(m)); }
    cb(null, r.media);
  };
  class Player extends EventEmitter {
    load(media: object, opts: object, cb: Cb) { r.loaded = { media, opts }; answer('load', cb); }
    getStatus(cb: Cb) { answer('status', cb); }
    play(cb: Cb) { r.media.playerState = 'PLAYING'; answer('play', cb); }
    pause(cb: Cb) { r.media.playerState = 'PAUSED'; answer('pause', cb); }
    stop(cb: Cb) { answer('stop', cb); }
    seek(seconds: number, cb: Cb) { r.media.currentTime = seconds; answer(`seek ${seconds}`, cb); }
  }
  class Client extends EventEmitter {
    constructor() { super(); r.client = this as unknown as EventEmitter & CastClient; }
    connect(options: unknown, cb: () => void) { r.connects.push(options); cb(); }
    launch(_app: unknown, cb: Cb<CastPlayer>) { r.launches++; r.player = new Player() as unknown as EventEmitter & CastPlayer; cb(null, r.player); }
    getStatus(cb: Cb) { cb(null, { volume: r.volume }); }
    setVolume(v: { level: number }, cb: Cb) { r.volume.level = v.level; r.asked.push(`volume ${v.level}`); cb(null); }
    stop(_p: unknown, cb: Cb) { r.asked.push('client stop'); cb(null); }
    close() { r.closed++; }
  }
  const real = castDeps.Client;
  castDeps.Client = Client as unknown as typeof castDeps.Client;
  t.after(() => { castDeps.Client = real; });
  const speaker = (port = 8009) => new CastTransport({ id: 'cast:x', kind: 'cast', name: 'Den TV', model: 'Chromecast', host: '192.0.2.40', port });
  return { r, speaker };
}

test('Cast: loads the song on the default receiver with its details, from the start or part-way in', async (t) => {
  const { r, speaker } = receiver(t);
  const tv = speaker();
  await tv.play(SONG, { title: 'Song', artist: 'Band', album: 'LP', contentType: 'audio/flac', artwork: 'http://192.0.2.1:8096/api/v1/art/a' }, 0);
  assert.deepEqual(r.connects, [{ host: '192.0.2.40', port: 8009 }]);
  assert.deepEqual([r.loaded!.media.contentId, r.loaded!.media.contentType, r.loaded!.media.streamType], [SONG, 'audio/flac', 'BUFFERED']);
  assert.deepEqual([r.loaded!.media.metadata.title, r.loaded!.media.metadata.artist, r.loaded!.media.metadata.albumName], ['Song', 'Band', 'LP']);
  assert.deepEqual(r.loaded!.opts, { autoplay: true });
  await tv.play(SONG, {}, 42.7);
  assert.deepEqual(r.loaded!.opts, { autoplay: true, currentTime: 42 });
  assert.equal(r.launches, 1); // the same connection
});

test('Cast: a speaker group is reached on its own port', async (t) => {
  const { r, speaker } = receiver(t);
  await speaker(32101).play(SONG, {}, 0);
  assert.deepEqual(r.connects, [{ host: '192.0.2.40', port: 32101 }]);
});

test('Cast: pause, resume, seek in whole seconds, volume as a fraction; state and volume are read back', async (t) => {
  const { r, speaker } = receiver(t);
  const tv = speaker();
  await tv.play(SONG, {}, 0);
  r.asked.length = 0;
  await tv.pause();
  await tv.resume();
  await tv.seek(61.6);
  await tv.setVolume(45);
  assert.deepEqual(r.asked, ['pause', 'play', 'seek 62', 'volume 0.45']);
  const s = await tv.status();
  assert.deepEqual([s.playing, s.position, s.duration, s.volume, s.streamUrl, s.ended], [true, 62, 180, 45, SONG, false]);
});

test('Cast: a receiver that takes the load and then cannot play says so', async (t) => {
  const { r, speaker } = receiver(t);
  Object.assign(r.media, { playerState: 'IDLE', idleReason: 'ERROR' });
  await assert.rejects(speaker().play(SONG, {}, 0), /could not play this/);
});

test('Cast: FINISHED is the end; a stale media session is asked for anew and the command sent again', async (t) => {
  const { r, speaker } = receiver(t);
  const tv = speaker();
  await tv.play(SONG, {}, 0);
  r.failOnce = 'INVALID_MEDIA_SESSION_ID';
  r.asked.length = 0;
  await tv.pause();
  assert.deepEqual(r.asked, ['pause', 'status', 'pause']);
  Object.assign(r.media, { playerState: 'IDLE', idleReason: 'FINISHED' });
  assert.equal((await tv.status()).ended, true);
});

test('Cast: the receiver app closing or the connection dying is "gone", never "ended", and stop then touches nothing', async (t) => {
  const { r, speaker } = receiver(t);
  const tv = speaker();
  await tv.play(SONG, {}, 0);
  r.player!.emit('close');
  const s = await tv.status();
  assert.deepEqual([s.gone, s.ended ?? false], [true, false]);
  r.asked.length = 0;
  await tv.stop();
  assert.deepEqual([r.asked, r.launches], [[], 1]); // not launched again just to stop
  // Never played on: nothing to stop either.
  const other = receiver(t);
  await other.speaker().stop();
  assert.equal(other.r.launches, 0);
});

test('Cast: a receiver that stops answering is let go of after the time limit', async (t) => {
  const { r, speaker } = receiver(t);
  const tv = speaker();
  await tv.play(SONG, {}, 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  r.silent = true;
  const read = tv.status();
  await new Promise((res) => setImmediate(res));
  t.mock.timers.tick(8000);
  assert.equal((await read).gone, true);
  assert.equal(r.closed, 1);
});
