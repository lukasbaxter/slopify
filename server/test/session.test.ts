import assert from 'node:assert/strict';
import test from 'node:test';
import { testServer } from './helpers.ts';

const phone = { id: 'phone-1', name: 'Phone', kind: 'phone', canPlay: true };
const laptop = { id: 'web-1', name: 'Laptop', kind: 'web', canPlay: true };
const remote = { id: 'remote-1', name: 'Remote', kind: 'service', canPlay: false };

/** A server with one album of five songs (a b c d e, three minutes each), and a playlist of e, a. */
async function setup(options: { random?: () => number; autoplay?: boolean } = {}) {
  const s = await testServer({}, options);
  for (const [i, title] of ['a', 'b', 'c', 'd', 'e'].entries()) {
    s.music.add(`Band/LP/0${i + 1} ${title}.mp3`, { artists: ['Band'], albumArtist: 'Band', album: 'LP', title, trackNo: i + 1 });
  }
  s.music.add('Other/Single/01 z.mp3', { artists: ['Other'], albumArtist: 'Other', album: 'Single', title: 'z', trackNo: 1 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const albumId = db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'LP'")!.id;
  const artistId = db.get<{ id: string }>("SELECT id FROM artists WHERE name = 'Band'")!.id;
  const api = async (method: string, path: string, body?: unknown, from?: { id: string }) => {
    const res = await s.call(method, path, { token, ...(body !== undefined && { body }), ...(from && { headers: { 'x-device-id': from.id } }) });
    return res;
  };
  const ok = async (method: string, path: string, body?: unknown, from?: { id: string }) => {
    const res = await api(method, path, body, from);
    assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  /** A device says what it is playing; also how a device makes itself known without a live connection. */
  const report = (device: typeof phone, entryId: string | null, positionMs: number, playing: boolean, controlSeq?: number) =>
    ok('POST', '/session/report', { device, entryId, positionMs, playing, ...(controlSeq !== undefined && { controlSeq }) });
  const here = (device: typeof phone) => report(device, null, 0, false);
  /** The session as text: the current song, then what is coming. */
  const show = (session: any) => `[${session.current?.track.title ?? ''}] ${session.upNext.map((e: any) => e.track.title).join(' ')}`.trim();
  // These tests are about the queue as the listener made it; what the server adds by itself has its own tests.
  if (!options.autoplay) await ok('PATCH', '/prefs', { autoplay: false });
  const playAlbum = (extra: object = {}, from = phone) => ok('POST', '/session/play', { source: { kind: 'album', id: albumId }, ...extra }, from);
  return { ...s, token, track, albumId, artistId, api, ok, report, here, show, playAlbum };
}

test('nothing yet: an empty session', async () => {
  const s = await setup();
  const session = await s.ok('GET', '/session');
  assert.deepEqual(
    { ...session, at: 0, serverTime: 0 },
    { rev: 0, playing: false, positionMs: 0, at: 0, serverTime: 0, controlSeq: 0, repeat: 'off', shuffle: 'off', context: null, sleep: null, device: null, current: null, upNext: [], length: 0, index: -1 },
  );
  assert.equal((await s.call('GET', '/session')).status, 401);
});

test('playing an album: on the device that asked, from the song picked', async () => {
  const s = await setup();
  // With no device connected there is nowhere to play.
  assert.equal((await s.api('POST', '/session/play', { source: { kind: 'album', id: s.albumId } })).status, 409);
  await s.here(phone);

  let session = await s.playAlbum();
  assert.equal(s.show(session), '[a] b c d e');
  assert.equal(session.playing, true);
  assert.deepEqual(session.device, { ...phone, online: true });
  assert.deepEqual(session.context, { kind: 'album', id: s.albumId, name: 'LP' });
  assert.deepEqual([session.length, session.index, session.controlSeq], [5, 0, 1]);

  session = await s.playAlbum({ startTrackId: s.track('c') });
  assert.equal(s.show(session), '[c] d e');
  assert.equal(session.index, 2);
  assert.equal((await s.api('POST', '/session/play', { source: { kind: 'album', id: s.albumId }, startTrackId: s.track('z') }, phone)).status, 404);
  assert.equal((await s.api('POST', '/session/play', { source: { kind: 'album', id: 'nope' } }, phone)).status, 404);

  // The position moves with the clock while playing, and stops at the song's end.
  s.clock.now += 22_000;
  assert.equal((await s.ok('GET', '/session')).positionMs, 22_000);
});

test('picking a song on another device changes the song where the music is; it does not take the music over', async () => {
  const s = await setup();
  await s.here(phone);
  await s.here(laptop);
  let session = await s.playAlbum({}, phone);
  assert.equal(session.device.id, phone.id);

  // The laptop picks another song: the phone plays it.
  session = await s.playAlbum({ startTrackId: s.track('c') }, laptop);
  assert.deepEqual([session.current.track.title, session.device.id, session.playing], ['c', phone.id, true]);
  // Paused on the phone, it is still where the session is.
  await s.ok('POST', '/session/pause', undefined, laptop);
  session = await s.playAlbum({ startTrackId: s.track('d') }, laptop);
  assert.deepEqual([session.current.track.title, session.device.id], ['d', phone.id]);

  // Only naming a device, or a transfer, moves the music.
  session = await s.playAlbum({ startTrackId: s.track('e'), deviceId: laptop.id }, laptop);
  assert.deepEqual([session.current.track.title, session.device.id], ['e', laptop.id]);
});

test('other things to play: a playlist, an artist, liked songs, a list of songs, the whole library', async () => {
  const s = await setup();
  await s.here(phone);
  const list = await s.ok('POST', '/playlists', { name: 'Mine', trackIds: [s.track('e'), s.track('a'), s.track('e')] });
  let session = await s.ok('POST', '/session/play', { source: { kind: 'playlist', id: list.id }, startIndex: 2 }, phone);
  assert.equal(session.index, 2, 'the second e, not the first');
  assert.deepEqual(session.context, { kind: 'playlist', id: list.id, name: 'Mine' });

  session = await s.ok('POST', '/session/play', { source: { kind: 'artist', id: s.artistId } }, phone);
  assert.equal(s.show(session), '[a] b c d e');
  assert.equal(session.context.name, 'Band');

  await s.ok('PUT', `/likes/tracks/${s.track('d')}`);
  session = await s.ok('POST', '/session/play', { source: { kind: 'liked' } }, phone);
  assert.equal(s.show(session), '[d]');

  session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('z'), 'gone', s.track('b')], name: 'Search' } }, phone);
  assert.equal(s.show(session), '[z] b');
  assert.deepEqual(session.context, { kind: 'tracks', id: null, name: 'Search' });

  session = await s.ok('POST', '/session/play', { source: { kind: 'library' } }, phone);
  assert.equal(session.length, 6);
  assert.equal(session.shuffle, 'off');
});

test('pause, resume, seek, next, previous', async () => {
  const s = await setup();
  await s.here(phone);
  await s.playAlbum();
  s.clock.now += 10_000;
  let session = await s.ok('POST', '/session/pause');
  assert.deepEqual([session.playing, session.positionMs], [false, 10_000]);
  s.clock.now += 60_000;
  // The phone was not heard from for a minute; a device has to be there to play.
  assert.equal((await s.api('POST', '/session/resume')).status, 409);
  assert.equal((await s.api('POST', '/session/resume', undefined, laptop)).status, 409, 'nor is one that never showed up');
  await s.here(phone);
  session = await s.ok('POST', '/session/resume');
  assert.deepEqual([session.playing, session.positionMs], [true, 10_000]);

  session = await s.ok('POST', '/session/seek', { positionMs: 999_999 });
  assert.equal(session.positionMs, 180_000, 'not past the end of the song');
  session = await s.ok('POST', '/session/seek', { positionMs: 5000 });

  // Previous: past the first seconds it restarts the song; near the start it goes back one.
  session = await s.ok('POST', '/session/previous');
  assert.equal(s.show(session), '[a] b c d e');
  assert.equal(session.positionMs, 0);
  session = await s.ok('POST', '/session/next');
  session = await s.ok('POST', '/session/next');
  assert.equal(s.show(session), '[c] d e');
  session = await s.ok('POST', '/session/previous');
  assert.equal(s.show(session), '[b] c d e');

  // Next on the last song: it stops there.
  for (let i = 0; i < 3; i++) session = await s.ok('POST', '/session/next');
  assert.equal(s.show(session), '[e]');
  session = await s.ok('POST', '/session/next');
  assert.deepEqual([s.show(session), session.playing, session.positionMs], ['[e]', false, 0]);
  // With repeat on, it goes round.
  await s.ok('POST', '/session/repeat', { repeat: 'all' });
  session = await s.ok('POST', '/session/next');
  assert.equal(s.show(session), '[a] b c d e');
});

test('skipping from a pause plays the song it lands on', async () => {
  const s = await setup();
  await s.here(phone);
  await s.playAlbum();
  await s.ok('POST', '/session/pause', undefined, phone);
  let session = await s.ok('POST', '/session/next', undefined, phone);
  assert.deepEqual([session.current.track.title, session.playing], ['b', true]);
  await s.ok('POST', '/session/pause', undefined, phone);
  session = await s.ok('POST', '/session/previous', undefined, phone);
  assert.deepEqual([session.current.track.title, session.playing], ['a', true]);
});

test('the playing device reports, and the session follows it', async () => {
  const s = await setup();
  await s.here(phone);
  let session = await s.playAlbum();
  const [a, b, c] = [session.current.id, session.upNext[0].id, session.upNext[1].id];
  const seq = session.controlSeq;

  // It is a little behind where the server guessed: the device is right.
  s.clock.now += 20_000;
  session = await s.report(phone, a, 17_000, true, seq);
  assert.equal(session.positionMs, 17_000);
  // It went on to the next songs by itself (it has them; the server was out of reach).
  s.clock.now += 400_000;
  session = await s.report(phone, c, 30_000, true, seq);
  assert.equal(s.show(session), '[c] d e');
  assert.equal(session.controlSeq, seq, 'nobody steered: the device moved');
  // Paused on the device itself.
  session = await s.report(phone, c, 31_000, false, seq);
  assert.equal(session.playing, false);

  // Another device presses Next. A report the phone made before it heard is ignored.
  session = await s.ok('POST', '/session/resume');
  session = await s.ok('POST', '/session/next', undefined, laptop);
  assert.equal(s.show(session), '[d] e');
  session = await s.report(phone, c, 33_000, true, seq);
  assert.equal(s.show(session), '[d] e', 'the old report changed nothing');
  session = await s.report(phone, session.current.id, 500, true, session.controlSeq);
  assert.equal(session.positionMs, 500);

  // The queue ran out on the device.
  session = await s.report(phone, null, 0, false, session.controlSeq);
  assert.equal(session.playing, false);
  // An entry the queue no longer has does not confuse anything.
  session = await s.report(phone, 'removed-long-ago', 0, true, session.controlSeq);
  assert.equal(s.show(session), '[d] e');
  assert.ok(b);
});

test('a device that is not the playing one cannot take over by reporting, unless nothing is playing', async () => {
  const s = await setup();
  await s.here(phone);
  await s.here(laptop);
  let session = await s.playAlbum();
  session = await s.report(laptop, session.upNext[0].id, 0, true);
  assert.equal(session.device.id, phone.id);
  assert.equal(s.show(session), '[a] b c d e');

  // The phone pauses. Now the laptop, which started playing by itself (it was offline), is the one playing.
  await s.ok('POST', '/session/pause');
  session = await s.report(laptop, session.upNext[1].id, 4000, true);
  assert.deepEqual([session.device.id, s.show(session), session.playing], [laptop.id, '[c] d e', true]);
  // A remote control never becomes the playing device.
  await s.ok('POST', '/session/pause');
  session = await s.report(remote, session.current.id, 0, true);
  assert.equal(session.device.id, laptop.id);
});

test('moving the sound to another device carries on from the same place', async () => {
  const s = await setup();
  await s.here(phone);
  await s.here(laptop);
  await s.here(remote);
  await s.playAlbum();
  s.clock.now += 25_000;
  let session = await s.ok('POST', '/session/transfer', { deviceId: laptop.id });
  assert.deepEqual([session.device.id, session.positionMs, session.playing, session.controlSeq], [laptop.id, 25_000, true, 2]);
  assert.deepEqual((await s.ok('GET', '/session/devices')).map((d: any) => [d.name, d.active]), [['Laptop', true], ['Phone', false], ['Remote', false]]);

  assert.equal((await s.api('POST', '/session/transfer', { deviceId: remote.id })).status, 400, 'a remote makes no sound');
  assert.equal((await s.api('POST', '/session/transfer', { deviceId: 'nobody' })).status, 409);
  session = await s.ok('POST', '/session/transfer', { deviceId: phone.id, play: false });
  assert.deepEqual([session.device.id, session.playing], [phone.id, false]);

  // A device not heard from for a while is not offered.
  s.clock.now += 40_000;
  await s.here(laptop);
  assert.deepEqual((await s.ok('GET', '/session/devices')).map((d: any) => d.name), ['Laptop']);
  assert.equal((await s.api('POST', '/session/transfer', { deviceId: phone.id })).status, 409);
  // Resume with the old device gone: the device asking takes over.
  session = await s.ok('POST', '/session/resume', undefined, laptop);
  assert.deepEqual([session.device.id, session.playing], [laptop.id, true]);
});

test('a playing device that vanishes: after a while the session stops saying music is playing', async () => {
  const s = await setup();
  await s.here(phone);
  let session = await s.playAlbum();
  s.clock.now += 10_000;
  await s.report(phone, session.current.id, 10_000, true, 1);
  s.clock.now += 20_000;
  assert.equal((await s.ok('GET', '/session')).playing, true, 'it may only be out of reach for a moment');
  s.clock.now += 20_000;
  session = await s.ok('GET', '/session');
  assert.deepEqual([session.playing, session.positionMs, session.device.online], [false, 10_000, false]);
  // It comes back, having played on by itself.
  session = await s.report(phone, session.upNext[0].id, 3000, true, session.controlSeq);
  assert.deepEqual([session.playing, s.show(session), session.device.online], [true, '[b] c d e', true]);
});

test('the queue: play next, add, remove with undo, move, play now, clear', async () => {
  const s = await setup();
  await s.here(phone);
  await s.playAlbum();
  let added = await s.ok('POST', '/session/queue', { trackIds: [s.track('z')], where: 'next' });
  assert.equal(s.show(added.session), '[a] z b c d e');
  assert.equal(added.session.upNext[0].origin, 'next');
  added = await s.ok('POST', '/session/queue', { trackIds: [s.track('a'), 'gone'] });
  assert.equal(s.show(added.session), '[a] z b c d e a');
  assert.equal((await s.api('POST', '/session/queue', { trackIds: ['gone'] })).status, 404);

  // Undo of the add: exactly that place goes, not the other "a".
  let session = await s.ok('POST', '/session/queue/remove', { entryIds: added.entryIds });
  assert.equal(s.show(session), '[a] z b c d e');
  assert.equal(session.controlSeq, 1, 'the playing song was not touched');

  const z = session.upNext[0];
  session = await s.ok('POST', '/session/queue/remove', { entryIds: [z.id] });
  assert.equal(s.show(session), '[a] b c d e');
  session = await s.ok('POST', '/session/queue/restore', { entryId: z.id, trackId: z.track.id, index: 1 });
  assert.equal(s.show(session), '[a] z b c d e');
  assert.equal(session.upNext[0].id, z.id);

  const e = session.upNext[4];
  session = await s.ok('POST', `/session/queue/${e.id}/move`, { to: 1 });
  assert.equal(s.show(session), '[a] e z b c d');
  session = await s.ok('POST', `/session/queue/${session.upNext[4].id}/move`, { to: 'next' });
  assert.equal(s.show(session), '[a] d e z b c');
  assert.equal((await s.api('POST', '/session/queue/nope/move', { to: 0 })).status, 404);

  // Removing the playing song moves on, and the device is told to.
  session = await s.ok('POST', '/session/queue/remove', { entryIds: [session.current.id] });
  assert.deepEqual([s.show(session), session.controlSeq, session.positionMs, session.playing], ['[d] e z b c', 2, 0, true]);

  session = await s.ok('POST', `/session/queue/${session.upNext[2].id}/play`);
  assert.equal(s.show(session), '[b] c');
  const whole = await s.ok('GET', '/session/queue?limit=3&offset=1');
  assert.deepEqual([whole.items.map((i: any) => i.track.title).join(''), whole.total, whole.index], ['ezb', 5, 3]);

  session = await s.ok('POST', '/session/queue/clear');
  assert.equal(s.show(session), '[b]');
  // The last song removed: nothing is left, and nothing plays.
  session = await s.ok('POST', '/session/queue/remove', { entryIds: [session.current.id] });
  assert.deepEqual([session.current, session.length, session.playing], [null, 0, false]);

  // Adding to an empty queue starts nothing.
  added = await s.ok('POST', '/session/queue', { trackIds: [s.track('c'), s.track('d')], where: 'next' });
  assert.deepEqual([s.show(added.session), added.session.playing], ['[c] d', false]);
});

test('shuffle and repeat are part of the session', async () => {
  let x = 5;
  const s = await setup({ random: () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) });
  await s.here(phone);
  await s.playAlbum();
  await s.ok('POST', '/session/queue', { trackIds: [s.track('z')], where: 'next' });
  let session = await s.ok('POST', '/session/shuffle', { shuffle: 'on' });
  assert.ok(s.show(session).startsWith('[a] z '));
  assert.equal(session.shuffle, 'on');
  assert.equal(session.upNext.slice(1).map((e: any) => e.track.title).sort().join(''), 'bcde');
  session = await s.ok('POST', '/session/shuffle', { shuffle: 'off' });
  assert.equal(s.show(session), '[a] z b c d e');

  // The next thing played is shuffled too while it is on; a picked song still starts it.
  await s.ok('POST', '/session/shuffle', { shuffle: 'on' });
  session = await s.playAlbum({ startTrackId: s.track('d') });
  assert.equal(session.current.track.title, 'd');
  assert.equal(session.upNext.map((e: any) => e.track.title).sort().join(''), 'abce');
  session = await s.playAlbum({ shuffle: false });
  assert.equal(s.show(session), '[a] b c d e');

  session = await s.ok('POST', '/session/repeat', { repeat: 'all' });
  assert.equal(session.repeat, 'all');
  session = await s.playAlbum({ startTrackId: s.track('e') });
  assert.equal(s.show(session), '[e] a b c d', 'going round: the start comes after the end');
  assert.equal(session.repeat, 'all', 'kept across what is played');
});

test('the sleep timer', async () => {
  const s = await setup();
  await s.here(phone);
  let session = await s.playAlbum();
  assert.equal((await s.api('POST', '/session/sleep', { sleep: { at: s.clock.now - 1 } })).status, 400);
  session = await s.ok('POST', '/session/sleep', { sleep: { at: s.clock.now + 60_000 } });
  assert.deepEqual(session.sleep, { at: s.clock.now + 60_000 });
  s.clock.now += 61_000;
  session = await s.report(phone, session.current.id, 61_000, true, session.controlSeq);
  assert.deepEqual([session.playing, session.sleep, session.controlSeq], [false, null, 2]);

  // "After this song": the next one does not start.
  await s.ok('POST', '/session/resume');
  session = await s.ok('POST', '/session/sleep', { sleep: { afterCurrent: true } });
  session = await s.report(phone, session.upNext[0].id, 0, true, session.controlSeq);
  assert.deepEqual([session.playing, session.sleep, s.show(session)], [false, null, '[b] c d e']);
  session = await s.ok('POST', '/session/sleep', { sleep: { afterCurrent: true } });
  assert.equal((await s.ok('POST', '/session/sleep', { sleep: null })).sleep, null);
});

test('listening is written down: plays for Home and history, and how each song was left', async () => {
  const s = await setup();
  await s.here(phone);
  let session = await s.playAlbum();
  const seq = session.controlSeq;
  const [a, b, c] = [session.current.id, session.upNext[0].id, session.upNext[1].id];
  const tick = async (entry: string | null, from: number, seconds: number, playing = true) => {
    for (let t = 0; t <= seconds; t += 5) {
      await s.report(phone, entry, from + t * 1000, playing, seq);
      s.clock.now += 5000;
    }
  };
  await tick(a, 0, 175);         // a: to the end
  await tick(b, 0, 5);           // b: five seconds, then skipped
  await tick(c, 0, 40);          // c: forty seconds, then it stops
  await s.report(phone, null, 0, false, seq);

  const events = s.services.db.all<{ title: string; reason: string; played_ms: number }>(
    'SELECT t.title, e.reason, e.played_ms FROM play_events e JOIN tracks t ON t.id = e.track_id ORDER BY e.id');
  assert.deepEqual(events.map((e) => [e.title, e.reason]), [['a', 'ended'], ['b', 'skipped'], ['c', 'stopped']]);
  assert.ok(Math.abs(events[0]!.played_ms - 180_000) <= 5000, String(events[0]!.played_ms));

  // Five seconds of b is not a play.
  const history = await s.ok('GET', '/history');
  assert.deepEqual(history.map((p: any) => p.track.title), ['c', 'a']);
  const plays = s.services.db.all<{ source_kind: string; source_id: string; listened_ms: number }>('SELECT source_kind, source_id, listened_ms FROM plays ORDER BY played_at');
  assert.deepEqual([plays[0]!.source_kind, plays[0]!.source_id], ['album', s.albumId], 'counted as played from the album');
  assert.ok(plays[0]!.listened_ms > 170_000);

  // A long pause is not listening.
  session = await s.playAlbum({ startTrackId: s.track('e') });
  await s.report(phone, session.current.id, 1000, false, session.controlSeq);
  s.clock.now += 600_000;
  await s.report(phone, null, 0, false, session.controlSeq);
  assert.equal(s.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM play_events')!.n, 3);
});

test('the session survives a restart of the server', async () => {
  const s = await setup();
  await s.here(phone);
  await s.playAlbum({ startTrackId: s.track('b') });
  await s.ok('POST', '/session/queue', { trackIds: [s.track('z')], where: 'next' });
  s.clock.now += 30_000;
  await s.report(phone, (await s.ok('GET', '/session')).current.id, 30_000, true, 1);
  await s.ok('POST', '/session/repeat', { repeat: 'one' });
  // What a new server would read: forget what is in memory.
  (s.services.sessions as any).live.clear();
  const session = await s.ok('GET', '/session');
  assert.equal(s.show(session), '[b] z c d e');
  assert.deepEqual([session.playing, session.positionMs, session.repeat, session.device.name, session.device.online], [false, 30_000, 'one', 'Phone', false]);
  assert.equal(session.context.name, 'LP');
});

test('a song whose file has gone drops out of the queue view', async () => {
  const s = await setup();
  await s.here(phone);
  await s.playAlbum();
  s.services.db.run('UPDATE tracks SET missing_since = 1 WHERE title = ?', 'b');
  assert.equal(s.show(await s.ok('GET', '/session')), '[a] c d e');
});
