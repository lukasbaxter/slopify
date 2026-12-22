import assert from 'node:assert/strict';
import test from 'node:test';
import type { OutputState } from '../../src/plugins/api.ts';
import { BluOSTransport } from '../../../plugins/speakers/bluos.ts';
import { Player } from '../../../plugins/speakers/player.ts';
import type { Speaker, Status, Transport } from '../../../plugins/speakers/types.ts';
import { bluosUnit, SONG } from './fakes.ts';

const tv: Speaker = { id: 'cast:x', kind: 'cast', name: 'Den TV', model: 'Chromecast', host: '192.0.2.40', port: 8009 };
const SPOTIFY = { service: 'Spotify', serviceName: 'Spotify', streamUrl: 'Spotify:spotify_pcm01:3' };

/** A player on a pretend speaker: the test says what the speaker reads as, and reads it by hand. */
function setup(t: test.TestContext, speaker = tv) {
  const told: string[] = [];
  const reports: OutputState[] = [];
  const now: Status = { playing: true, state: 'PLAYING', position: 0, duration: 0, volume: 30 };
  const transport: Transport = {
    play: async (_url, meta, startAt) => { told.push(`play ${meta?.title} ${startAt}`); },
    pause: async () => { told.push('pause'); },
    resume: async () => { told.push('resume'); },
    seek: async (s) => { told.push(`seek ${s}`); },
    stop: async () => { told.push('stop'); },
    setVolume: async (v) => { told.push(`volume ${v}`); },
    status: async () => ({ ...now }),
    close: () => { told.push('close'); },
  };
  const player = new Player(speaker, {
    transport: () => transport, report: (s) => reports.push(s), log: () => {},
    group: () => ({ ids: new Set(), found: [] }), busy: async () => false, take: async () => {},
  });
  t.after(() => player.stop());
  const reads = async (s: Partial<Status>) => {
    Object.assign(now, s);
    await player.tick();
    return reports.at(-1);
  };
  return { player, told, reports, reads, last: () => reports.at(-1) };
}

test('a speaker: the clock waits where the song was started until the speaker is heard there', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 30);
  assert.deepEqual(s.told, ['play a 30']);
  await s.reads({ position: 0 }); // still loading
  assert.deepEqual([s.player.position, s.player.held], [30, true]);
  await s.reads({ position: 30.6 });
  assert.equal(s.player.held, false);
  assert.deepEqual([s.last()!.playing, s.last()!.volume, Math.round(s.last()!.positionMs / 100)], [true, 30, 306]);
});

test('a speaker: pause, resume, seek and volume go to it, and its clock follows', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 5 });
  await s.player.pause();
  assert.equal(s.player.playing, false);
  await s.player.resume();
  await s.player.seek(90);
  assert.deepEqual([s.player.position, s.player.playing], [90, true]);
  await s.player.setVolume(55);
  assert.deepEqual(s.told, ['play a 0', 'pause', 'resume', 'seek 90', 'volume 55']);
  // What the speaker reads right after is not shown over the level just set.
  await s.reads({ position: 91, volume: 30 });
  assert.equal(s.last()!.volume, 55);
});

test('a speaker paused from its own remote shows as paused where it was', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 40 });
  const r = await s.reads({ playing: false, state: 'PAUSED', position: 41 });
  assert.deepEqual([r!.playing, r!.positionMs, r!.ended, r!.lost], [false, 41_000, undefined, undefined]);
});

test('the end of the song is said once, and nothing more is read until the next one', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 178 });
  const r = await s.reads({ playing: false, state: 'IDLE', position: 0, ended: true });
  assert.deepEqual([r!.ended, r!.playing, r!.positionMs], [true, false, 180_000]);
  assert.equal(s.told.includes('stop'), false); // the speaker is kept for the next song
});

test('a speaker that stops by itself near the end has finished, even when it never said so (and counted back to 0 first)', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 178.5 });
  await s.reads({ position: 0 }); // BluOS resets its counter a moment before it reports the stop
  const r = await s.reads({ playing: false, state: 'stop', position: 0 });
  assert.equal(r!.ended, true);
});

test('"ended" far from the end is a stop from outside: the speaker is let go, not given the next song', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 60 });
  const r = await s.reads({ playing: false, state: 'IDLE', ended: true });
  assert.deepEqual([r!.lost, r!.ended, r!.playing], [true, undefined, false]);
});

test('a stop in the middle that is not the end shows as paused there', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 60 });
  const r = await s.reads({ playing: false, state: 'IDLE', position: 0 });
  assert.deepEqual([r!.playing, r!.lost, r!.ended, Math.round(r!.positionMs / 1000)], [false, undefined, undefined, 60]);
});

test('another app taking the speaker: read twice, then it is let go of without being stopped', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await s.reads({ position: 20 });
  await s.reads({ state: 'stream', ...SPOTIFY });
  assert.equal(s.last()!.lost, undefined); // once is not enough
  const r = await s.reads({ state: 'stream', ...SPOTIFY });
  assert.equal(r!.lost, true);
  assert.deepEqual(s.told, ['play a 0', 'close']);
  // Our own stream with a service name on it is ours.
  const own = setup(t);
  await own.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await own.reads({ state: 'stream', service: 'Capture', streamUrl: SONG });
  await own.reads({ state: 'stream', service: 'Capture', streamUrl: SONG });
  assert.equal(own.last()?.lost, undefined);
});

test('a speaker that went away is let go of', async (t) => {
  const s = setup(t);
  await s.player.play(SONG, { title: 'a', duration: 180 }, 0);
  const r = await s.reads({ playing: false, state: 'IDLE', gone: true });
  assert.deepEqual([r!.lost, r!.playing], [true, false]);
  assert.equal(s.player.transport, null);
});

test('a speaker that cannot start says why, and is not left looking as if it plays', async (t) => {
  const s = setup(t);
  const failing: Transport = { ...({} as Transport), play: async () => { throw new Error('the TV is off'); }, stop: async () => {}, close: () => {} };
  const p = new Player(tv, { transport: () => failing, report: () => {}, log: () => {}, group: () => ({ ids: new Set(), found: [] }), busy: async () => false, take: async () => {} });
  await assert.rejects(p.play(SONG, { title: 'a' }, 10), /the TV is off/);
  assert.deepEqual([p.playing, p.position], [false, 10]);
  void s;
});

test('the server stopping: a speaker another app took is left exactly as it is; one playing our song is stopped', async (t) => {
  const taken = setup(t);
  await taken.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await taken.reads({ state: 'pause', playing: false, ...SPOTIFY }); // Spotify, paused: still not ours
  await taken.player.shutdown();
  assert.equal(taken.told.includes('stop'), false);
  const ours = setup(t);
  await ours.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await ours.player.shutdown();
  assert.deepEqual(ours.told.slice(-2), ['stop', 'close']);
});

// --- BluOS groups ---------------------------------------------------------------

async function group(t: test.TestContext) {
  const hall = await bluosUnit(t, 'Hall');
  const stairs = await bluosUnit(t, 'Stairs');
  const attic = await bluosUnit(t, 'Attic');
  const members = [stairs.speaker, attic.speaker];
  const busy = new Set<string>();
  const reports: OutputState[] = [];
  const player = new Player(hall.speaker, {
    transport: (d) => new BluOSTransport(d), report: (s) => reports.push(s), log: () => {},
    group: () => ({ ids: new Set(members.map((m) => m.id)), found: members }), busy: async (m) => busy.has(m.id), take: async () => {},
  });
  t.after(() => player.stop());
  return { hall, stairs, attic, player, busy, reports };
}

test('a BluOS group: the rest of the group joins the speaker that was picked, and is let go when the music leaves', async (t) => {
  const g = await group(t);
  await g.player.play(SONG, { title: 'a', duration: 180 }, 0);
  assert.deepEqual(g.hall.unit.slaves.map((s) => s.port), [g.stairs.port, g.attic.port]);
  assert.deepEqual(g.player.members.map((m) => m.name), ['Stairs', 'Attic']);
  // The next song: the members it has stay linked, they are not added again.
  g.hall.calls.length = 0;
  await g.player.play(SONG, { title: 'b', duration: 180 }, 0);
  assert.deepEqual(g.hall.calls.filter((c) => /Slave/.test(c)), []);
  assert.equal(g.hall.unit.slaves.length, 2);
  await g.player.stop();
  assert.deepEqual([g.hall.unit.slaves, g.hall.unit.state, g.player.members], [[], 'stop', []]);
});

test('a BluOS group: a member busy with other music is left alone, and one picked for itself leaves the group', async (t) => {
  const g = await group(t);
  g.busy.add(g.attic.speaker.id);
  await g.player.play(SONG, { title: 'a', duration: 180 }, 0);
  assert.deepEqual(g.player.members.map((m) => m.name), ['Stairs']);
  assert.equal(g.attic.calls.length, 0);
  await g.player.dropMember(g.stairs.speaker.id);
  assert.deepEqual([g.hall.unit.slaves, g.player.members, g.hall.unit.state], [[], [], 'play']);
});

test("a BluOS group: its volume is its loudest speaker, and a change keeps every speaker's share (a muted one stays muted)", async (t) => {
  const g = await group(t);
  Object.assign(g.hall.unit, { volume: 40 });
  Object.assign(g.stairs.unit, { volume: 20 });
  Object.assign(g.attic.unit, { volume: 0 });
  await g.player.play(SONG, { title: 'a', duration: 180 }, 0);
  await g.player.setVolume(20);
  assert.deepEqual([g.hall.unit.volume, g.stairs.unit.volume, g.attic.unit.volume], [20, 10, 0]);
  // Back up within the same drag: from the levels it started with, not the rounded ones.
  await g.player.setVolume(80);
  assert.deepEqual([g.hall.unit.volume, g.stairs.unit.volume, g.attic.unit.volume], [80, 40, 0]);
});

test('a BluOS group: a member that stops answering is dropped after two misses, and the rest plays on', async (t) => {
  const g = await group(t);
  await g.player.play(SONG, { title: 'a', duration: 180 }, 0);
  g.attic.down = true;
  // The fake hangs up (ECONNRESET), which a busy BluOS also does: that alone never drops a member.
  await g.player.setVolume(30);
  await g.player.setVolume(31);
  assert.equal(g.player.members.length, 2);
  // Not there at all: refused.
  (g.attic.speaker as { port: number }).port = 1;
  await g.player.setVolume(32);
  await g.player.setVolume(33);
  assert.deepEqual(g.player.members.map((m) => m.name), ['Stairs']);
  assert.equal(g.hall.unit.state, 'play');
});
