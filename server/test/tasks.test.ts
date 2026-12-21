import assert from 'node:assert/strict';
import test from 'node:test';
import type { Schedule } from '@slopify/contract';
import { openDb } from '../src/core/db.ts';
import { isDue, nextRun, parseSetting, previousPoint, Scheduler, type SettingDef, type TaskDef } from '../src/tasks/scheduler.ts';
import { testServer } from './helpers.ts';

const HOUR = 3_600_000;
const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const ran = (startedAt: number, endedAt = startedAt) => ({ startedAt, endedAt, ok: true, summary: '' });

test('daily and weekly schedules fire at their time, and catch up after downtime', () => {
  const daily: Schedule = { mode: 'daily', at: '04:00' };
  // Wednesday 2026-07-15.
  assert.equal(previousPoint(daily, local(2026, 7, 15, 12)), local(2026, 7, 15, 4));
  assert.equal(previousPoint(daily, local(2026, 7, 15, 3)), local(2026, 7, 14, 4));
  assert.equal(isDue(daily, null, local(2026, 7, 15, 3)), true);
  assert.equal(isDue(daily, ran(local(2026, 7, 14, 4)), local(2026, 7, 15, 3, 59)), false);
  assert.equal(isDue(daily, ran(local(2026, 7, 14, 4)), local(2026, 7, 15, 4)), true);
  // The server was off at 04:00: due as soon as it is back.
  assert.equal(isDue(daily, ran(local(2026, 7, 12, 4)), local(2026, 7, 15, 9)), true);
  assert.equal(nextRun(daily, ran(local(2026, 7, 15, 4)), local(2026, 7, 15, 9)), local(2026, 7, 16, 4));

  const weekly: Schedule = { mode: 'weekly', day: 0, at: '06:00' }; // Sunday
  assert.equal(previousPoint(weekly, local(2026, 7, 15, 12)), local(2026, 7, 12, 6));
  assert.equal(previousPoint(weekly, local(2026, 7, 12, 5)), local(2026, 7, 5, 6));
  assert.equal(nextRun(weekly, ran(local(2026, 7, 12, 6)), local(2026, 7, 15)), local(2026, 7, 19, 6));
});

test('an interval counts from when the last run ended', () => {
  const every: Schedule = { mode: 'interval', hours: 1 };
  assert.equal(isDue(every, null, 0), true);
  // Started three hours ago, finished half an hour ago: not due yet.
  assert.equal(isDue(every, ran(0, 2.5 * HOUR), 3 * HOUR), false);
  assert.equal(isDue(every, ran(0, 2.5 * HOUR), 3.5 * HOUR), true);
  assert.equal(nextRun(every, ran(0, 2.5 * HOUR), 3 * HOUR), 3.5 * HOUR);
  assert.equal(isDue({ mode: 'off' }, null, 0), false);
  assert.equal(nextRun({ mode: 'watch' }, null, 0), null);
});

test('setting values are fitted to their type and range', () => {
  const number = { key: 'n', label: 'N', type: 'number', min: 1, max: 8, default: 2 } as const;
  assert.equal(parseSetting(number, 5), 5);
  assert.equal(parseSetting(number, '99'), 8);
  assert.equal(parseSetting(number, 'many'), undefined);
  assert.equal(parseSetting(number, true), undefined);
  const select: SettingDef = { key: 's', label: 'S', type: 'select', options: [{ value: 'a', label: 'A' }], default: 'a' };
  assert.equal(parseSetting(select, 'a'), 'a');
  assert.equal(parseSetting(select, 'z'), undefined);
  assert.equal(parseSetting({ key: 't', label: 'T', type: 'toggle', default: false }, 'yes'), undefined);
  assert.equal(parseSetting({ key: 'x', label: 'X', type: 'text', default: '', maxLength: 3 }, '  hello '), 'hel');
});

/** A scheduler with tasks that finish when told to. */
function harness() {
  const clock = { now: local(2026, 7, 15, 12) };
  const logs: string[] = [];
  const scheduler = new Scheduler(openDb(':memory:'), () => clock.now, (m) => logs.push(m));
  const gates = new Map<string, { finish: (summary: string) => void; fail: (message: string) => void }>();
  const started: string[] = [];
  const task = (id: string, extra: Partial<TaskDef> = {}) =>
    scheduler.add({
      id, name: id, description: '', schedule: { mode: 'interval', hours: 1 },
      run: () => new Promise<string>((resolve, reject) => {
        started.push(id);
        gates.set(id, { finish: resolve, fail: (m) => reject(new Error(m)) });
      }),
      ...extra,
    });
  const settle = () => new Promise((r) => setImmediate(r));
  return { scheduler, clock, logs, gates, started, task, settle };
}

test('scheduled tasks run one at a time and take turns; an "alongside" task does not wait', async () => {
  const h = harness();
  h.task('a'); h.task('b'); h.task('side', { alongside: true });
  h.scheduler.tick();
  await h.settle();
  assert.deepEqual(h.started, ['side', 'a']);
  h.scheduler.tick();
  await h.settle();
  assert.deepEqual(h.started, ['side', 'a'], 'b waits while a runs');

  h.clock.now += 2 * HOUR;
  h.gates.get('a')!.finish('done a');
  await h.settle();
  h.scheduler.tick();
  await h.settle();
  assert.deepEqual(h.started, ['side', 'a', 'b']);
  // a is due again (if its interval had counted from its start), but it only just ended.
  h.gates.get('b')!.finish('done b');
  await h.settle();
  h.scheduler.tick();
  await h.settle();
  assert.deepEqual(h.started, ['side', 'a', 'b']);

  const a = h.scheduler.describe('a');
  assert.deepEqual([a.lastRun?.ok, a.lastRun?.summary, a.running], [true, 'done a', null]);
  assert.equal(a.nextRunAt, a.lastRun!.endedAt + HOUR);
  assert.equal(h.scheduler.describe('side').running?.step, 'Starting');
  h.gates.get('side')!.finish('');
  await h.scheduler.idle();
});

test('a task that fails is recorded and runs again next time; one that is running is not started twice', async () => {
  const h = harness();
  h.task('a');
  assert.equal(h.scheduler.run('a'), true);
  assert.equal(h.scheduler.run('a'), false);
  assert.throws(() => h.scheduler.runNow('a'), /already running/);
  await h.settle();
  h.gates.get('a')!.fail('disk on fire');
  await h.scheduler.idle();
  const a = h.scheduler.describe('a');
  assert.deepEqual([a.lastRun?.ok, a.lastRun?.summary], [false, 'disk on fire']);
  assert.ok(h.logs.some((l) => l.includes('disk on fire')));

  // A task that throws before returning a promise is a failed run too, not a crash.
  h.scheduler.add({ id: 'bad', name: 'bad', description: '', schedule: { mode: 'off' }, run: () => { throw new Error('at once'); } });
  h.scheduler.run('bad');
  await h.scheduler.idle();
  assert.equal(h.scheduler.describe('bad').lastRun?.summary, 'at once');
  assert.throws(() => h.scheduler.run('nope'), /track|task|No such|not/i);
});

test('schedule and settings changes are kept, and settings are read live', async () => {
  const h = harness();
  let seen: unknown[] = [];
  h.scheduler.add({
    id: 'a', name: 'A', description: '', schedule: { mode: 'daily', at: '04:00' },
    settings: [
      { key: 'power', label: 'Power', type: 'number', min: 1, max: 10, default: 3 },
      { key: 'mode', label: 'Mode', type: 'select', options: [{ value: 'slow', label: 'Slow' }, { value: 'fast', label: 'Fast' }], default: 'slow' },
    ],
    info: () => 'half done',
    run: async (ctx) => {
      seen = [ctx.setting('power'), ctx.setting('mode')];
      ctx.step('Working', 0.5);
      return 'ok';
    },
  });
  assert.deepEqual(h.scheduler.describe('a').settings.map((s) => [s.key, s.value]), [['power', 3], ['mode', 'slow']]);
  assert.equal(h.scheduler.describe('a').info, 'half done');
  h.scheduler.setSettings('a', { power: 50 });
  h.scheduler.setSettings('a', { mode: 'fast' });
  assert.throws(() => h.scheduler.setSettings('a', { mode: 'warp' }), /Mode/);
  assert.throws(() => h.scheduler.setSettings('a', { nope: 1 }), /no setting/);
  h.scheduler.run('a');
  await h.scheduler.idle();
  assert.deepEqual(seen, [10, 'fast']);

  assert.equal(h.scheduler.setSchedule('a', { mode: 'off' }).nextRunAt, null);
  assert.throws(() => h.scheduler.setSchedule('a', { mode: 'watch' }), /no folder/);
  h.clock.now += 48 * HOUR;
  h.scheduler.tick();
  await h.settle();
  assert.equal(h.scheduler.isRunning('a'), false, 'off means off');
});

test('the admin sees and runs tasks over the API; the scan task scans', async () => {
  const s = await testServer();
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A'], album: 'One', title: 'Alpha' });
  const token = await s.login('admin', 'first-password');
  const list = (await s.call('GET', '/tasks', { token })).body;
  assert.deepEqual(list.map((t: { id: string }) => t.id), ['scan', 'cache', 'loudness', 'credits', 'pictures', 'folders', 'backup', 'lyrics']);
  assert.deepEqual([list[0].schedule, list[0].canWatch, list[0].lastRun], [{ mode: 'daily', at: '04:00' }, true, null]);
  assert.match(list[1].info, /GB of/);

  const started = await s.call('POST', '/tasks/scan/run', { token });
  assert.equal(started.status, 200);
  assert.ok(started.body.running);
  await s.services.scheduler.idle();
  const scan = (await s.call('GET', '/tasks', { token })).body[0];
  assert.deepEqual([scan.lastRun.ok, scan.lastRun.summary], [true, '1 files, 1 new, 0 changed, 0 moved, 0 gone']);
  assert.equal((await s.call('GET', '/library', { token })).body.tracks, 1);

  assert.deepEqual((await s.call('PUT', '/tasks/scan/schedule', { token, body: { schedule: { mode: 'weekly', day: 2, at: '01:30' } } })).body.schedule, { mode: 'weekly', day: 2, at: '01:30' });
  assert.equal((await s.call('PUT', '/tasks/scan/schedule', { token, body: { schedule: { mode: 'daily', at: '25:00' } } })).status, 400);
  assert.equal((await s.call('PUT', '/tasks/cache/schedule', { token, body: { schedule: { mode: 'watch' } } })).status, 400);
  assert.equal((await s.call('POST', '/tasks/nope/run', { token })).status, 404);

  const made = await s.call('POST', '/users', { token, body: { name: 'guest' } });
  const guest = await s.login('guest', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: guest, body: { password: 'guest-password-1' } });
  assert.equal((await s.call('GET', '/tasks', { token: guest })).status, 403);
});
