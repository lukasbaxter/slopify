// Scheduled tasks: every recurring chore the server has, in one list the
// admin can see, with when it last ran, what it did, and a Run now button.
//
// This is the only timer for background work in the server: one tick a
// minute. Tasks run one at a time, because most of them walk the same disks;
// a task marked `alongside` is short or must not wait, and runs regardless.
import fs from 'node:fs';
import type { Schedule, TaskSetting } from '@slopify/contract';
import type { z } from 'zod';
import type { Db } from '../core/db.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';

export type SettingDef = { key: string; label: string; help?: string } & (
  | { type: 'select'; options: { value: string; label: string }[]; default: string }
  | { type: 'number'; min: number; max: number; unit?: string; default: number }
  | { type: 'toggle'; default: boolean }
  | { type: 'text'; default: string; placeholder?: string; maxLength?: number }
);
type Value = string | number | boolean;

export interface TaskContext {
  /** Says what the task is doing now; `progress` is 0 to 1 when known. */
  step(text: string, progress?: number | null): void;
  log(message: string): void;
  /** A setting's current value. Read it each time: the admin may change it mid-run. */
  setting<T extends Value = Value>(key: string): T;
}

export interface TaskDef {
  id: string;
  name: string;
  description: string;
  schedule: Schedule;
  /** A folder whose changes can start the task (schedule mode "watch"). */
  watchDir?: string;
  settings?: SettingDef[];
  /** Runs beside the others instead of waiting its turn. */
  alongside?: boolean;
  /** A line about the state of the task's work, shown while it is not running. */
  info?: () => string | null;
  /** Does the work and returns one line saying what was done. */
  run(ctx: TaskContext): Promise<string>;
}

interface LastRun { startedAt: number; endedAt: number; ok: boolean; summary: string }

const HOUR = 3_600_000;
const DAY = 86_400_000;
const WATCH_DELAY_MS = 2 * 60_000;

/** A setting value from outside, fitted to the setting's type and range; undefined when it is not one. */
export function parseSetting(def: SettingDef, value: unknown): Value | undefined {
  if (def.type === 'toggle') return typeof value === 'boolean' ? value : undefined;
  if (def.type === 'select') return def.options.some((o) => o.value === value) ? (value as string) : undefined;
  if (def.type === 'text') return typeof value === 'string' ? value.trim().slice(0, def.maxLength ?? 200) : undefined;
  const n = Number(value);
  return typeof value !== 'boolean' && value !== '' && Number.isFinite(n) ? Math.min(def.max, Math.max(def.min, Math.round(n))) : undefined;
}

/**
 * The latest moment a daily or weekly schedule should have fired, in the
 * server's local time. A task is due when its last start is before that
 * moment, so one missed while the server was down is caught up at start.
 */
export function previousPoint(schedule: Schedule, now: number): number | null {
  if (schedule.mode !== 'daily' && schedule.mode !== 'weekly') return null;
  const [h, m] = schedule.at.split(':').map(Number) as [number, number];
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (schedule.mode === 'weekly') d.setDate(d.getDate() - ((d.getDay() - schedule.day + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - (schedule.mode === 'weekly' ? 7 : 1));
  return d.getTime();
}

export function isDue(schedule: Schedule, last: LastRun | null, now: number): boolean {
  // An interval counts from when the last run ended: a chore that takes
  // longer than its interval would otherwise be due again the moment it
  // finishes, and nothing else would get a turn.
  if (schedule.mode === 'interval') return !last || now - last.endedAt >= schedule.hours * HOUR;
  if (schedule.mode === 'daily' || schedule.mode === 'weekly') return !last || last.startedAt < previousPoint(schedule, now)!;
  return false; // "off" and "watch" never fire from the clock
}

export function nextRun(schedule: Schedule, last: LastRun | null, now: number): number | null {
  if (schedule.mode === 'off' || schedule.mode === 'watch') return null;
  if (isDue(schedule, last, now)) return now;
  if (schedule.mode === 'interval') return last!.endedAt + schedule.hours * HOUR;
  return previousPoint(schedule, now)! + (schedule.mode === 'weekly' ? 7 : 1) * DAY;
}

export class Scheduler {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly defs: TaskDef[] = [];
  private readonly running = new Map<string, { startedAt: number; step: string; progress: number | null; done: Promise<void> }>();
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private timer: NodeJS.Timeout | null = null;
  /** Where the round of scheduled tasks last stopped, so a long one cannot starve those after it. */
  private turn = -1;

  constructor(db: Db, now: () => number, log: (message: string) => void) {
    this.db = db;
    this.now = now;
    this.log = log;
  }

  add(def: TaskDef) {
    if (this.defs.some((d) => d.id === def.id)) throw new Error(`Task ${def.id} is defined twice`);
    this.defs.push(def);
  }

  /** Takes a task off the list (a plugin that was switched off). What it kept, its schedule and last run, stays for when it is back. */
  remove(id: string) {
    const at = this.defs.findIndex((d) => d.id === id);
    if (at >= 0) this.defs.splice(at, 1);
  }

  /** Begins ticking: the first tick a minute after start, not during it. */
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 60_000);
    this.timer.unref();
    this.syncWatchers();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  /** Resolves when nothing is running. For tests and shutdown. */
  async idle() {
    while (this.running.size) await Promise.all([...this.running.values()].map((r) => r.done));
  }

  // --- stored state -------------------------------------------------------

  private state(id: string) {
    const row = this.db.get<{ schedule: string | null; settings: string | null; last_run: string | null }>(
      'SELECT schedule, settings, last_run FROM task_state WHERE id = ?', id);
    // A row that does not parse (a hand edit) reads as "never changed", not as a crash.
    const parse = <T>(text: string | null | undefined): T | null => {
      try {
        return text ? (JSON.parse(text) as T) : null;
      } catch {
        return null;
      }
    };
    return {
      schedule: parse<Schedule>(row?.schedule),
      settings: parse<Record<string, unknown>>(row?.settings) ?? {},
      last: parse<LastRun>(row?.last_run),
    };
  }

  private save(id: string, column: 'schedule' | 'settings' | 'last_run', value: unknown) {
    this.db.run(
      `INSERT INTO task_state (id, ${column}) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET ${column} = excluded.${column}`,
      id, JSON.stringify(value),
    );
  }

  private def(id: string): TaskDef {
    const def = this.defs.find((d) => d.id === id);
    if (!def) throw notFound('task');
    return def;
  }

  private scheduleOf(def: TaskDef): Schedule {
    const saved = this.state(def.id).schedule;
    return saved && (saved.mode !== 'watch' || def.watchDir) ? saved : def.schedule;
  }

  /** A task's settings: what was saved, over its defaults. */
  settings(id: string): Record<string, Value> {
    const def = this.def(id);
    const saved = this.state(id).settings;
    return Object.fromEntries((def.settings ?? []).map((s) => [s.key, parseSetting(s, saved[s.key]) ?? s.default]));
  }

  // --- running ------------------------------------------------------------

  /** A scheduled chore is in progress (those run one at a time). */
  private get busy() {
    // One taken off the list while it ran held nothing up: only tasks that run alongside can be.
    return [...this.running.keys()].some((id) => this.defs.some((d) => d.id === id && !d.alongside));
  }

  isRunning(id: string) {
    return this.running.has(id);
  }

  /** Starts a task now. False when it is already running. */
  run(id: string): boolean {
    const def = this.def(id);
    if (this.running.has(id)) return false;
    const state = { startedAt: this.now(), step: 'Starting', progress: null as number | null, done: Promise.resolve() };
    const ctx: TaskContext = {
      step: (text, progress = null) => {
        state.step = text;
        state.progress = progress === null ? null : Math.min(1, Math.max(0, progress));
      },
      log: (message) => this.log(`task ${id}: ${message}`),
      setting: <T extends Value>(key: string) => this.settings(id)[key] as T,
    };
    const finish = (ok: boolean, summary: string) => {
      this.save(id, 'last_run', { startedAt: state.startedAt, endedAt: this.now(), ok, summary } satisfies LastRun);
      this.running.delete(id);
    };
    this.running.set(id, state);
    // Started through a promise, so a task that throws at once is a failed run, not a crash.
    state.done = Promise.resolve()
      .then(() => def.run(ctx))
      .then(
        (summary) => finish(true, summary),
        (err: Error) => {
          this.log(`task ${id} failed: ${err.message}`);
          finish(false, err.message);
        },
      );
    return true;
  }

  /** One look at the clock. Called every minute; tests call it themselves. */
  tick() {
    this.syncWatchers(); // also brings back a watcher that an error took away
    const due = (def: TaskDef) => !this.running.has(def.id) && isDue(this.scheduleOf(def), this.state(def.id).last, this.now());
    for (const def of this.defs) if (def.alongside && due(def)) this.run(def.id);
    if (this.busy) return;
    for (let i = 1; i <= this.defs.length; i++) {
      const index = (this.turn + i) % this.defs.length;
      const def = this.defs[index]!;
      if (def.alongside || !due(def)) continue;
      this.turn = index;
      this.run(def.id);
      return;
    }
  }

  /**
   * "When files change": a watcher per task set to it. The task starts two
   * minutes after the first change, however many follow: files keep landing
   * while an album is copied in.
   */
  private syncWatchers() {
    if (!this.timer) return;
    for (const def of this.defs) {
      const want = !!def.watchDir && this.scheduleOf(def).mode === 'watch';
      const have = this.watchers.get(def.id);
      if (want && !have) {
        try {
          const watcher = fs.watch(def.watchDir!, { recursive: true }, () => {
            // Tasks write into the watched folder themselves (lyrics and
            // covers saved beside the music). While one is busy the changes
            // are its own, not new music; reacting would loop forever.
            if (this.busy || this.pending.has(def.id)) return;
            const timer = setTimeout(() => {
              this.pending.delete(def.id);
              if (!this.busy) this.run(def.id);
            }, WATCH_DELAY_MS);
            timer.unref();
            this.pending.set(def.id, timer);
          });
          watcher.on('error', (err) => {
            // A dead watcher (the share went away) is dropped, so the next tick makes a new one.
            this.log(`task ${def.id}: watching stopped (${err.message}); will try again`);
            watcher.close();
            this.watchers.delete(def.id);
          });
          this.watchers.set(def.id, watcher);
          this.log(`task ${def.id}: watching ${def.watchDir} for changes`);
        } catch (err) {
          this.log(`task ${def.id}: cannot watch ${def.watchDir}: ${(err as Error).message}`);
        }
      } else if (!want && have) {
        have.close();
        this.watchers.delete(def.id);
        clearTimeout(this.pending.get(def.id));
        this.pending.delete(def.id);
      }
    }
  }

  // --- for the admin ------------------------------------------------------

  describe(id: string) {
    const def = this.def(id);
    const schedule = this.scheduleOf(def);
    const { last } = this.state(id);
    const values = this.settings(id);
    const running = this.running.get(id);
    let info: string | null = null;
    try {
      info = def.info?.() ?? null;
    } catch {
      // A broken info line must not take the task list down.
    }
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      schedule,
      canWatch: !!def.watchDir,
      nextRunAt: nextRun(schedule, last, this.now()),
      // parseSetting keeps each value the type of its setting; the compiler cannot see that.
      settings: (def.settings ?? []).map((s) => ({ ...s, value: values[s.key]! })) as z.infer<typeof TaskSetting>[],
      running: running ? { startedAt: running.startedAt, step: running.step, progress: running.progress } : null,
      lastRun: last,
      info,
    };
  }

  list() {
    return this.defs.map((d) => this.describe(d.id));
  }

  runNow(id: string) {
    if (!this.run(id)) throw conflict('That task is already running');
    return this.describe(id);
  }

  setSchedule(id: string, schedule: Schedule) {
    const def = this.def(id);
    if (schedule.mode === 'watch' && !def.watchDir) throw badRequest('This task has no folder to watch');
    this.save(id, 'schedule', schedule);
    this.syncWatchers();
    return this.describe(id);
  }

  setSettings(id: string, values: Record<string, unknown>) {
    const def = this.def(id);
    const next: Record<string, Value> = this.settings(id);
    for (const [key, value] of Object.entries(values)) {
      const setting = (def.settings ?? []).find((s) => s.key === key);
      if (!setting) throw badRequest(`This task has no setting "${key}"`);
      const parsed = parseSetting(setting, value);
      if (parsed === undefined) throw badRequest(`Not a valid value for "${setting.label}"`);
      next[key] = parsed;
    }
    this.save(id, 'settings', next);
    return this.describe(id);
  }
}
