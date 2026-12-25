// The plugins this server has: found in folders at start, switched on and
// off and set up by an admin, and asked when the server wants something
// only they can get. See api.ts for what a plugin is.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginSetting, TaskSetting } from '@slopify/contract';
import type { z } from 'zod';
import type { Db } from '../core/db.ts';
import { badRequest, notFound } from '../core/errors.ts';
import { parseSetting } from '../tasks/scheduler.ts';
import type { Answer, Asked, Capability, Host, Library, Plugin, PluginTask, Provides, Served, Setting, Value } from './api.ts';

/** An order as given, fitted to the setting: known things only, each once. Undefined when it is not a list. */
function parseOrder(def: Extract<Setting, { type: 'order' }>, value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const known = new Set(def.options.map((o) => o.value));
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && known.has(v)))];
}
const CAPABILITIES: Capability[] = [
  'lyrics', 'trackCredits', 'albumCover', 'artistPicture', 'artistBackdrop', 'sendMail', 'nextSongs', 'similarSongs', 'songsForWords', 'artistMix', 'outputs',
];
const TIMEOUT_MS = 15_000;
const LONGEST_TIMEOUT_MS = 60_000;
/** How often the saved state is looked at again: it may have been changed from the command line, which is another process. */
const FRESH_MS = 15_000;
const MAX_BYTES = 30 * 1024 * 1024;

interface Loaded {
  plugin: Plugin;
  builtIn: boolean;
  /** What it answers while it is on and its setup worked. */
  provides: Provides;
  /** Why its setup failed, in its own words. */
  error: string | null;
  /** What it answers its own service with, and the key that service must send. */
  serve: { key: string; answer: (asked: Asked) => Promise<Served | null> | Served | null } | null;
  hasTask: boolean;
  timers: NodeJS.Timeout[];
  /** The saved state it was last started with, to notice when that changes. */
  startedWith: string;
}

/** The rest of the server, as far as plugins use it. Given once everything is put together. */
export interface Attached {
  library: Library;
  /** Looks at folders of the music folder now. */
  scan(folders: string[]): Promise<number>;
  /** Lists a plugin's task with the server's own, or takes it away again (null). */
  setTask(pluginId: string, task: PluginTask | null): void;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'follow' }) => Promise<Response>;

export class Plugins {
  private readonly db: Db;
  private readonly log: (message: string) => void;
  private readonly fetchImpl: FetchLike;
  private readonly version: string;
  private readonly loaded = new Map<string, Loaded>();
  private attached: Attached | null = null;
  private lookedAt = 0;
  private readonly watchers: ((id: string, provides: Provides) => void | Promise<void>)[] = [];

  constructor(deps: { db: Db; log: (message: string) => void; version: string; fetch?: FetchLike }) {
    this.db = deps.db;
    this.log = deps.log;
    this.version = deps.version;
    this.fetchImpl = deps.fetch ?? ((url, init) => fetch(url, init));
  }

  attach(attached: Attached) {
    this.attached = attached;
  }

  // --- finding them ------------------------------------------------------

  /** Every folder in `dir` that holds a plugin.ts or plugin.js. One that does not load is said and skipped. */
  async load(dir: string, builtIn: boolean) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      return; // no such folder: no plugins there
    }
    for (const name of names) {
      const file = ['plugin.ts', 'plugin.js'].map((f) => path.join(dir, name, f)).find((f) => fs.existsSync(f));
      if (!file) continue;
      try {
        const plugin = ((await import(pathToFileURL(file).href)) as { default?: Plugin }).default;
        if (!plugin || typeof plugin.id !== 'string' || typeof plugin.setup !== 'function') throw new Error('its default export is not a plugin');
        await this.add(plugin, builtIn);
      } catch (err) {
        this.log(`Plugin in ${path.join(dir, name)} was not loaded: ${(err as Error).message}`);
      }
    }
  }

  async add(plugin: Plugin, builtIn = false) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(plugin.id)) throw new Error(`"${plugin.id}" is not a plugin id (lower-case letters, digits, dashes)`);
    if (this.loaded.has(plugin.id)) throw new Error(`there are two plugins called "${plugin.id}"`);
    this.loaded.set(plugin.id, { plugin, builtIn, provides: {}, error: null, serve: null, hasTask: false, timers: [], startedWith: '' });
    await this.start(plugin.id);
  }

  /** Calls back whenever a plugin has started, stopped or been set up anew, with what it answers now. */
  watch(watcher: (id: string, provides: Provides) => void | Promise<void>) {
    this.watchers.push(watcher);
  }

  // --- their state -------------------------------------------------------

  private saved(id: string) {
    return this.db.get<{ enabled: number; settings: string }>('SELECT enabled, settings FROM plugins WHERE id = ?', id);
  }

  private state(id: string): { enabled: boolean | null; settings: Record<string, unknown> } {
    const row = this.saved(id);
    if (!row) return { enabled: null, settings: {} };
    let settings: Record<string, unknown> = {};
    try {
      settings = JSON.parse(row.settings) as Record<string, unknown>;
    } catch {
      // As if nothing was set.
    }
    return { enabled: row.enabled === 1, settings };
  }

  private enabled(l: Loaded) {
    return this.state(l.plugin.id).enabled ?? l.plugin.enabledByDefault === true;
  }

  private value(def: Setting, saved: Record<string, unknown>): Value {
    if (def.type === 'secret') return typeof saved[def.key] === 'string' ? (saved[def.key] as string) : '';
    if (def.type === 'order') return parseOrder(def, saved[def.key]) ?? def.default;
    return (saved[def.key] === undefined ? undefined : parseSetting(def, saved[def.key])) ?? def.default;
  }

  /**
   * A plugin whose saved state is not the one it was started with starts
   * again: it was switched on or set up from the command line while the
   * server runs. Looked at now and then, when plugins are asked for.
   */
  private fresh() {
    const now = Date.now();
    if (Math.abs(now - this.lookedAt) < FRESH_MS) return;
    this.lookedAt = now;
    void this.refresh();
  }

  /** Starts again every plugin whose saved state is not the one it was started with. */
  async refresh() {
    for (const [id, l] of this.loaded) {
      if (JSON.stringify(this.saved(id) ?? null) !== l.startedWith) await this.start(id);
    }
  }

  /** What a plugin keeps for itself is stored beside its settings, under names no setting has. */
  private keep(id: string, key: string, value?: string | null): string | null {
    const state = this.state(id);
    const name = `kept:${key}`;
    if (value !== undefined) {
      const settings = { ...state.settings };
      if (value === null) delete settings[name];
      else settings[name] = value;
      this.db.run(
        'INSERT INTO plugins (id, enabled, settings) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET settings = excluded.settings',
        id, (state.enabled ?? this.loaded.get(id)?.plugin.enabledByDefault === true) ? 1 : 0, JSON.stringify(settings),
      );
      // Its own note, not a change of its settings: no reason to start it again.
      const l = this.loaded.get(id);
      if (l) l.startedWith = JSON.stringify(this.saved(id) ?? null);
      return value;
    }
    const kept = state.settings[name];
    return typeof kept === 'string' ? kept : null;
  }

  private host(l: Loaded): Host {
    const plugin = l.plugin;
    const settings = plugin.settings ?? [];
    const attached = () => {
      if (!this.attached) throw new Error('The server is not put together yet');
      return this.attached;
    };
    const guarded = async (run: () => Promise<void> | void) => {
      try {
        await run();
      } catch (err) {
        this.log(`${plugin.id}: ${(err as Error).message}`);
      }
    };
    return {
      version: this.version,
      log: (message) => this.log(`${plugin.id}: ${message}`),
      get library() {
        return attached().library;
      },
      scan: (folders) => attached().scan(folders),
      serve: (key, answer) => {
        l.serve = { key, answer };
      },
      task: (task) => {
        l.hasTask = true;
        attached().setTask(plugin.id, task);
      },
      every: (seconds, run) => {
        // Never the only thing that keeps the process alive: the command line starts plugins too.
        const soon = setTimeout(() => void guarded(run), 1000);
        const timer = setInterval(() => void guarded(run), Math.max(1, seconds) * 1000);
        soon.unref();
        timer.unref();
        l.timers.push(soon, timer);
      },
      keep: (key, value) => this.keep(plugin.id, key, value),
      setting: <T extends Value>(key: string) => {
        const def = settings.find((s) => s.key === key);
        if (!def) throw new Error(`Plugin "${plugin.id}" has no setting "${key}"`);
        return this.value(def, this.state(plugin.id).settings) as T;
      },
      fetch: async (url, init = {}) => {
        if (!/^https?:\/\//i.test(url)) throw new Error('Only http and https addresses can be asked');
        const res = await this.fetchImpl(url, {
          method: init.method ?? 'GET',
          headers: { 'user-agent': `Slopify/${this.version} (${plugin.id} plugin)`, ...init.headers },
          ...(init.body !== undefined && { body: init.body }),
          signal: AbortSignal.timeout(Math.min(LONGEST_TIMEOUT_MS, Math.max(1, init.timeoutMs ?? TIMEOUT_MS))),
          redirect: 'follow',
        });
        const bytes = async () => {
          const declared = Number(res.headers.get('content-length') ?? 0);
          if (declared > MAX_BYTES) throw new Error('The answer is too large');
          const body = new Uint8Array(await res.arrayBuffer());
          if (body.length > MAX_BYTES) throw new Error('The answer is too large');
          return body;
        };
        const answer: Answer = {
          status: res.status,
          header: (name) => res.headers.get(name),
          bytes,
          text: async () => Buffer.from(await bytes()).toString('utf8'),
          json: async () => JSON.parse(Buffer.from(await bytes()).toString('utf8')) as unknown,
        };
        return answer;
      },
    };
  }

  /** (Re)starts a plugin: its setup runs if it is on, and what it answers is noted. */
  private async start(id: string) {
    const l = this.loaded.get(id)!;
    l.provides = {};
    l.error = null;
    l.serve = null;
    for (const timer of l.timers) clearTimeout(timer);
    l.timers = [];
    if (l.hasTask) this.attached?.setTask(id, null);
    l.hasTask = false;
    l.startedWith = JSON.stringify(this.saved(id) ?? null);
    try {
      if (this.enabled(l)) l.provides = (await l.plugin.setup(this.host(l))) ?? {};
    } catch (err) {
      l.error = (err as Error).message || 'It failed to start';
      this.log(`Plugin "${id}" failed to start: ${l.error}`);
    }
    for (const watcher of this.watchers) await watcher(id, l.provides);
  }

  // --- for the admin -------------------------------------------------------

  private shown(l: Loaded) {
    const saved = this.state(l.plugin.id).settings;
    return {
      id: l.plugin.id,
      name: l.plugin.name,
      description: l.plugin.description,
      version: l.plugin.version,
      builtIn: l.builtIn,
      enabled: this.enabled(l),
      provides: CAPABILITIES.filter((c) => typeof l.provides[c] === 'function'),
      error: l.error,
      actions: (l.plugin.actions ?? []).map((a) => ({
        id: a.id, label: a.label, ...(a.help && { help: a.help }), whileOff: a.whileOff === true,
        input: (a.input ?? []).map((def) => ({ ...def, value: def.default }) as z.infer<typeof TaskSetting>),
      })),
      settings: (l.plugin.settings ?? []).map((def) =>
        def.type === 'secret'
          ? { key: def.key, label: def.label, ...(def.help && { help: def.help }), type: 'secret' as const, set: this.value(def, saved) !== '' }
          : ({ ...def, value: this.value(def, saved) } as z.infer<typeof PluginSetting>)),
    };
  }

  list() {
    this.fresh();
    return [...this.loaded.values()].map((l) => this.shown(l));
  }

  /** Switches a plugin on or off and changes settings. Only the keys given change; a secret given as '' is forgotten. */
  async configure(id: string, change: { enabled?: boolean | undefined; values?: Record<string, Value> | undefined }) {
    const l = this.loaded.get(id);
    if (!l) throw notFound('plugin');
    const state = this.state(id);
    const settings = { ...state.settings };
    for (const [key, given] of Object.entries(change.values ?? {})) {
      const def = (l.plugin.settings ?? []).find((s) => s.key === key);
      if (!def) throw badRequest(`This plugin has no setting "${key}"`);
      if (def.type === 'secret') {
        if (typeof given !== 'string' || given.length > 2000) throw badRequest(`"${def.label}" is not valid`);
        if (given === '') delete settings[key];
        else settings[key] = given;
        continue;
      }
      const value = def.type === 'order' ? parseOrder(def, given) : Array.isArray(given) ? undefined : parseSetting(def, given);
      if (value === undefined) throw badRequest(`"${def.label}" is not valid`);
      settings[key] = value;
    }
    const enabled = change.enabled ?? this.enabled(l);
    this.db.run(
      'INSERT INTO plugins (id, enabled, settings) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, settings = excluded.settings',
      id, enabled ? 1 : 0, JSON.stringify(settings),
    );
    await this.start(id);
    return this.shown(l);
  }

  /** Runs one of a plugin's actions. What it says, or why it failed, is for the admin. */
  async act(id: string, actionId: string, given: Record<string, Value>): Promise<{ ok: boolean; message: string }> {
    const l = this.loaded.get(id);
    const action = l?.plugin.actions?.find((a) => a.id === actionId);
    if (!l || !action) throw notFound('plugin action');
    if (!this.enabled(l) && !action.whileOff) throw badRequest('Switch the plugin on first');
    const values: Record<string, Value> = {};
    for (const def of action.input ?? []) {
      const value = given[def.key] === undefined || Array.isArray(given[def.key]) ? def.default : parseSetting(def, given[def.key]);
      if (value === undefined) throw badRequest(`"${def.label}" is not valid`);
      values[def.key] = value;
    }
    try {
      return { ok: true, message: await action.run(this.host(l), values, l.provides) };
    } catch (err) {
      return { ok: false, message: (err as Error).message || 'It failed' };
    }
  }

  // --- asking them ---------------------------------------------------------

  /** The plugins that answer this, in the order they are asked. */
  providers<C extends Capability>(capability: C): { plugin: string; ask: NonNullable<Provides[C]> }[] {
    const out: { plugin: string; ask: NonNullable<Provides[C]> }[] = [];
    this.fresh();
    for (const l of this.loaded.values()) {
      const ask = l.provides[capability];
      if (typeof ask === 'function') out.push({ plugin: l.plugin.id, ask: ask.bind(l.provides) as NonNullable<Provides[C]> });
    }
    return out;
  }

  /** What a plugin answers its own service with, when it is on and answers at all. */
  served(id: string): Loaded['serve'] {
    this.fresh();
    return this.loaded.get(id)?.serve ?? null;
  }

  /** Stops the plugins' timers. For shutdown and tests. */
  stop() {
    for (const l of this.loaded.values()) {
      for (const timer of l.timers) clearTimeout(timer);
      l.timers = [];
    }
  }
}
