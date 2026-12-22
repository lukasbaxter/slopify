// Devices the server plays on itself: network speakers and TVs that a
// plugin knows how to drive (see `outputs` in plugins/api.ts). Each one is
// a device in every account's play session, like a phone or a browser,
// except that the server stands in for it here: it follows the session the
// way a device does, tells the plugin what to play, and reports back to
// the session what the speaker says it is doing.
//
// One speaker plays for one account at a time. Whoever puts music on it
// last has it; the session it had before is left paused where it was.
import crypto from 'node:crypto';
import { API_PREFIX } from '@slopify/contract';
import type { Accounts } from '../auth/accounts.ts';
import type { Db } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { AUDIO_MIME } from '../playback/files.ts';
import type { Sources } from '../playback/sources.ts';
import type { Tickets } from '../playback/tickets.ts';
import type { Output, OutputDriver, OutputsHost, OutputSong, OutputState, Provides } from '../plugins/api.ts';
import type { Plugins } from '../plugins/plugins.ts';
import type { DeviceInfo, Sessions, SessionView } from './sessions.ts';

/** The sign-in a speaker's stream addresses belong to, one per account. It is listed among the account's devices. */
const SIGN_IN = 'Speakers';
/** A session this far from where the speaker is has been moved on purpose: a seek. */
const SEEK_MS = 2000;

type Entry = NonNullable<SessionView['current']>;

interface Out {
  plugin: string;
  output: Output;
  info: DeviceInfo;
  shown: ReturnType<Sessions['share']>;
  volume: number | null;
  /** Each account's session as last told, and the ones not looked at yet. */
  sessions: Map<string, SessionView>;
  changed: Set<string>;
  /** The account it plays for, the queue entry it has, and the session command it last acted on. */
  owner: string | null;
  loaded: string | null;
  seq: number;
  /** Where the speaker is, as last told or heard. */
  playing: boolean;
  positionMs: number;
  at: number;
  /** A command is on its way to it. What it says meanwhile is from before the command. */
  busy: boolean;
  /** An end or a loss it reported meanwhile, looked at once the command is done. */
  waiting: { state: OutputState; loaded: string | null; seq: number } | null;
}

export class Outputs {
  private readonly db: Db;
  private readonly plugins: Plugins;
  private readonly sessions: Sessions;
  private readonly sources: Sources;
  private readonly tickets: Tickets;
  private readonly accounts: Accounts;
  private readonly address: () => string | null;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly drivers = new Map<string, OutputDriver>();
  private readonly hosts = new Map<string, OutputsHost>();
  /** By device id in the sessions. */
  private readonly outs = new Map<string, Out>();

  constructor(deps: {
    db: Db; plugins: Plugins; sessions: Sessions; sources: Sources; tickets: Tickets; accounts: Accounts;
    address: () => string | null; now: () => number; log: (message: string) => void;
  }) {
    this.db = deps.db;
    this.plugins = deps.plugins;
    this.sessions = deps.sessions;
    this.sources = deps.sources;
    this.tickets = deps.tickets;
    this.accounts = deps.accounts;
    this.address = deps.address;
    this.now = deps.now;
    this.log = deps.log;
    this.plugins.watch((id, provides) => this.restart(id, provides));
  }

  // --- the plugins -----------------------------------------------------------

  /** A plugin started, stopped or was set up anew: what it had goes, what it has now comes. */
  private async restart(plugin: string, provides: Provides) {
    await this.stop(plugin);
    if (typeof provides.outputs !== 'function') return;
    const address = this.address;
    const host: OutputsHost = {
      announce: (list) => { if (this.hosts.get(plugin) === host) this.announce(plugin, list); },
      report: (id, state) => { if (this.hosts.get(plugin) === host) this.heard(plugin, id, state); },
      get address() { return address(); },
    };
    this.hosts.set(plugin, host);
    try {
      this.drivers.set(plugin, await provides.outputs(host));
    } catch (err) {
      this.hosts.delete(plugin);
      this.announce(plugin, []);
      this.log(`Plugin "${plugin}" could not start its outputs: ${(err as Error).message}`);
    }
  }

  private async stop(plugin: string) {
    const driver = this.drivers.get(plugin);
    this.hosts.delete(plugin);
    this.drivers.delete(plugin);
    this.announce(plugin, []);
    await driver?.close().catch((err: Error) => this.log(`Plugin "${plugin}": ${err.message}`));
  }

  /** At shutdown: every session on a speaker is left paused, and the plugins let go of their speakers. */
  async close() {
    for (const plugin of [...this.drivers.keys()]) await this.stop(plugin);
  }

  /** The id a plugin's device has among an account's devices (those are at most 64 characters). */
  private key(plugin: string, id: string) {
    const key = `${plugin}:${id}`;
    return key.length <= 64 ? key : `${plugin}:${crypto.createHash('sha256').update(id).digest('hex').slice(0, 40)}`;
  }

  private announce(plugin: string, list: Output[]) {
    const now = new Map(list.map((o) => [this.key(plugin, o.id), o]));
    for (const [key, out] of this.outs) {
      if (out.plugin !== plugin) continue;
      const o = now.get(key);
      // A device with another name or shape is another device to the sessions.
      if (o && o.name === out.output.name && o.kind === out.output.kind) continue;
      this.release(out);
      out.shown.withdraw();
      this.outs.delete(key);
    }
    for (const [key, o] of now) {
      const have = this.outs.get(key);
      if (have) {
        if (have.output.model !== o.model) have.shown.show({ model: o.model, volume: have.volume });
        have.output = o;
        continue;
      }
      const info: DeviceInfo = { id: key, name: o.name.slice(0, 80) || 'Speaker', kind: o.kind, canPlay: true };
      const out: Out = {
        plugin, output: o, info, volume: null, sessions: new Map(), changed: new Set(),
        owner: null, loaded: null, seq: -1, playing: false, positionMs: 0, at: this.now(), busy: false, waiting: null,
        shown: undefined as never,
      };
      this.outs.set(key, out);
      out.shown = this.sessions.share(info, { model: o.model, volume: null }, (userId) => (message) => {
        if (message.type !== 'session') return;
        out.sessions.set(userId, message.session);
        out.changed.add(userId);
        this.work(out);
      });
    }
  }

  // --- following the sessions --------------------------------------------------

  /** One command at a time per speaker, and always from the newest session: a burst of skips loads only the song it lands on. */
  private work(out: Out) {
    if (out.busy) return;
    out.busy = true;
    void (async () => {
      try {
        // Told from inside the session's own change: it is acted on after that is done.
        await Promise.resolve();
        while (out.changed.size) {
          const userId = out.changed.values().next().value as string;
          out.changed.delete(userId);
          await this.follow(out, userId);
        }
      } finally {
        out.busy = false;
      }
      const w = out.waiting;
      out.waiting = null;
      // Still about what it has now: a command since would have changed that.
      if (w && w.loaded === out.loaded && w.seq === out.seq) this.heard(out.plugin, out.output.id, w.state);
      else if (out.changed.size) this.work(out);
    })();
  }

  private position(out: Out) {
    return out.playing ? out.positionMs + Math.max(0, this.now() - out.at) : out.positionMs;
  }

  private set(out: Out, playing: boolean, positionMs: number) {
    out.playing = playing;
    out.positionMs = Math.max(0, positionMs);
    out.at = this.now();
  }

  /** Makes the speaker do what an account's session says, if that session is on it. */
  private async follow(out: Out, userId: string) {
    const s = out.sessions.get(userId);
    const driver = this.drivers.get(out.plugin);
    if (!s || !driver || this.outs.get(out.info.id) !== out) return;
    const here = s.device?.id === out.info.id && !!s.current;
    if (out.owner !== userId) {
      // Only music that is to play takes a speaker from someone else.
      if (!here || !s.playing) return;
      this.release(out);
      out.owner = userId;
      out.seq = -1;
    }
    try {
      if (!here) {
        // The music moved to another device, or there is none left.
        out.owner = null;
        if (out.loaded) await driver.stop(out.output.id);
        out.loaded = null;
        this.set(out, false, 0);
        return;
      }
      const entry = s.current!;
      if (s.controlSeq === out.seq && entry.id === out.loaded) return;
      let want = s.playing ? s.positionMs + Math.max(0, s.serverTime - s.at) : s.positionMs;
      if (entry.id !== out.loaded) {
        if (want < 1000) want = 0;
        if (s.playing) {
          this.set(out, true, want);
          await driver.play(out.output.id, await this.song(userId, entry), want);
          out.loaded = entry.id;
          this.set(out, true, want);
        } else {
          // Shown paused on a song: nothing is loaded until it is to play.
          if (out.loaded) await driver.stop(out.output.id);
          out.loaded = null;
          this.set(out, false, want);
        }
      } else {
        const moved = Math.abs(want - this.position(out)) > SEEK_MS;
        if (!s.playing && moved) {
          // A seek while paused: it starts from there when it is to play.
          await driver.stop(out.output.id);
          out.loaded = null;
          this.set(out, false, want);
        } else if (!s.playing) {
          if (out.playing) await driver.pause(out.output.id);
          this.set(out, false, this.position(out));
        } else {
          if (moved) await driver.seek(out.output.id, want);
          if (!out.playing) await driver.resume(out.output.id);
          this.set(out, true, moved ? want : this.position(out));
        }
      }
      out.seq = s.controlSeq;
    } catch (err) {
      // The speaker did not take it: the session shows the music stopped, where it was.
      this.log(`${out.info.name}: ${(err as Error).message}`);
      out.loaded = null;
      out.seq = s.controlSeq;
      this.set(out, false, s.positionMs);
    }
    this.tell(out);
  }

  /** A song as the plugin gets it: what to show, and where to fetch it. */
  private async song(userId: string, entry: Entry): Promise<OutputSong> {
    const t = entry.track;
    const source = await this.sources.find(t.id);
    return {
      title: t.title,
      artist: t.artists.map((a) => a.name).join(', ') || t.albumArtist.name,
      album: t.album.title,
      durationMs: t.durationMs,
      mime: (source && AUDIO_MIME[source.ext]) ?? 'audio/mpeg',
      stream: `${API_PREFIX}/stream/${encodeURIComponent(t.id)}?t=${encodeURIComponent(this.ticket(userId))}`,
      art: t.art ? `${API_PREFIX}/art/${encodeURIComponent(t.art)}?size=640` : null,
    };
  }

  /** A speaker cannot sign in: its addresses carry a ticket of a sign-in the server keeps for the account. */
  private ticket(userId: string): string {
    let id = this.db.get<{ id: string }>(
      "SELECT id FROM tokens WHERE user_id = ? AND kind = 'service' AND device = ? AND expires_at > ?", userId, SIGN_IN, this.now())?.id;
    if (!id) id = this.accounts.userForToken(this.accounts.signInAs(userId, SIGN_IN, 'service').token)!.tokenId;
    return this.tickets.issue(id).ticket;
  }

  // --- what the speaker says -----------------------------------------------------

  /** Says to the owner's session what the speaker is on, as a device of the account's own would. */
  private tell(out: Out, moved = false) {
    const userId = out.owner;
    const s = userId ? out.sessions.get(userId) : null;
    if (!userId || !s || s.device?.id !== out.info.id) return;
    const entryId = out.loaded ?? s.current?.id ?? null;
    if (!entryId) return;
    this.report(out, userId, { entryId, positionMs: Math.round(this.position(out)), playing: out.playing && !!out.loaded, controlSeq: out.seq, moved });
  }

  private report(out: Out, userId: string, report: { entryId: string; positionMs: number; playing: boolean; controlSeq: number; moved?: boolean }) {
    try {
      return this.sessions.report(userId, out.info, report, false);
    } catch (err) {
      this.log(`${out.info.name}: ${(err as Error).message}`);
      return null;
    }
  }

  /** The speaker is no longer this account's: its session is left paused where the music was. */
  private release(out: Out) {
    const userId = out.owner;
    const entryId = out.loaded;
    const positionMs = Math.round(this.position(out));
    out.owner = null;
    out.loaded = null;
    this.set(out, false, positionMs);
    const s = userId ? out.sessions.get(userId) : null;
    if (userId && entryId && s?.device?.id === out.info.id) this.report(out, userId, { entryId, positionMs, playing: false, controlSeq: out.seq });
  }

  private heard(plugin: string, id: string, state: OutputState) {
    const out = this.outs.get(this.key(plugin, id));
    if (!out) return;
    if (state.volume !== undefined && state.volume !== out.volume) {
      out.volume = state.volume;
      out.shown.show({ model: out.output.model, volume: out.volume });
    }
    if (!out.owner) return;
    if (out.busy) {
      if (state.ended || state.lost) out.waiting = { state, loaded: out.loaded, seq: out.seq };
      return;
    }
    if (state.lost) {
      if (out.loaded) this.set(out, false, state.positionMs);
      return this.release(out);
    }
    if (!out.loaded) return;
    if (state.ended) return this.ended(out);
    // A speaker's clock that was set anew (it was only now heard where it was sent) is passed on at once.
    const moved = Math.abs(state.positionMs - this.position(out)) > 300;
    this.set(out, state.playing, state.positionMs);
    this.tell(out, moved);
  }

  /** The song played out: on to the next one, as a device of the account's own goes on by itself. */
  private ended(out: Out) {
    const userId = out.owner!;
    const s = out.sessions.get(userId);
    const done = out.loaded!;
    out.loaded = null;
    this.set(out, false, 0);
    if (!s || s.current?.id !== done) return;
    const next = s.repeat === 'one' ? s.current : s.upNext[0];
    if (!next) {
      // The end of the queue: it stays on the last song, at its start.
      this.report(out, userId, { entryId: done, positionMs: 0, playing: false, controlSeq: out.seq });
      return;
    }
    const after = this.report(out, userId, { entryId: next.id, positionMs: 0, playing: true, controlSeq: out.seq });
    if (!after) return;
    // What the session says now is played: the next song, or nothing when its sleep timer was waiting for this.
    out.sessions.set(userId, after);
    out.changed.add(userId);
    this.work(out);
  }

  // --- for the routes --------------------------------------------------------------

  async setVolume(deviceId: string, level: number) {
    const out = this.outs.get(deviceId);
    const driver = out && this.drivers.get(out.plugin);
    if (!out || !driver) throw notFound('device with a volume');
    await driver.setVolume(out.output.id, level);
    out.volume = level;
    out.shown.show({ model: out.output.model, volume: level });
  }
}
