// One speaker being played on: it is told what to play, its own clock is
// followed, and what it does by itself is noticed: the song running out,
// someone pausing it on the speaker, another app taking it over, the speaker
// going away. What comes after a song, and whose music it is, is the
// server's business; this only says what the speaker is doing.
//
// A BluOS speaker that is in one of the household's groups takes the rest
// of its group along (BluOS's own sync, so neighbouring rooms stay in time)
// for as long as it plays, and lets them go when the music leaves.
import type { OutputState } from '../../server/src/plugins/api.ts';
import { BluOSTransport } from './bluos.ts';
import { OURS, type PlayMeta, type Speaker, type Status, type Transport } from './types.ts';

// A member dropped for not answering is not tried again for this long, unless
// discovery finds it again first.
const DOWN_RETRY_MS = 90_000;
const UNREACHABLE = /EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|timed out/i;

export interface PlayerDeps {
  transport(speaker: Speaker): Transport;
  /** What the speaker is doing, for the server. */
  report(state: OutputState): void;
  log(m: string): void;
  /** The speakers that are to play along with this one (its group without itself): all of them by id, and those on the network now. */
  group(): { ids: Set<string>; found: Speaker[] };
  /** Whether a speaker is busy with other music: its own input, another app, someone else's Slopify. */
  busy(speaker: Speaker): Promise<boolean>;
  /** A speaker joins this one's group: whatever else had it lets go. */
  take(speaker: Speaker): Promise<void>;
}

const level100 = (level: number) => Math.max(0, Math.min(100, Math.round(level)));
const errorText = (e: unknown) => `${(e as { code?: string } | null)?.code ?? ''} ${(e as Error | null)?.message ?? ''}`;

export class Player {
  readonly speaker: Speaker;
  transport: Transport | null = null;
  /** The rest of the speaker's group, playing along through BluOS sync. */
  members: Speaker[] = [];
  playing = false;
  anchor = { pos: 0, at: Date.now() };
  duration = 0;
  volume: number | null = null;
  // Held: told to play from `anchor.pos` (a start, a seek, a resume) but not
  // heard there yet. The clock stays put until the speaker's own counter
  // moves on from that spot (tick), so the lyrics, the visualizer and every
  // screen start with the sound instead of running ahead of a speaker that
  // is still loading (BluOS lagged a seek by a second or more).
  held = false;
  private readonly d: PlayerDeps;
  private volumeHeldUntil = 0;
  private timer: NodeJS.Timeout | null = null;
  private starting = false;
  private ticking = false;
  private lastTick = 0;
  private lastRead: { pos: number; at: number } | null = null;
  private groupReadAt = 0;
  // How far into the current song playback got (seconds). A BluOS speaker
  // that finishes a song resets its counter to 0 a moment before it reports
  // 'stop'; the clock followed it, and the end then read as a stop from the
  // speaker's own app (frozen at 0:00.75, and the queue went quiet). The end
  // is judged by this instead.
  private reached = 0;
  /** A seek or a pause is on its way: the poll leaves the clock alone until then. */
  private busyUntil = 0;
  private ops: Promise<void> = Promise.resolve();
  /** Commands received, and those received and not done yet. */
  private cmdSeq = 0;
  private cmds = 0;
  private foreignReads = 0;
  private unanswered = 0;
  private balance: { at: number; top: number; levels: { sp: Speaker; level: number | null }[] } | null = null;
  private misses = new Map<string, number>();
  /** Members dropped for not answering; `lost`: discovery lost it since. */
  private down = new Map<string, { at: number; lost: boolean }>();

  constructor(speaker: Speaker, deps: PlayerDeps) {
    this.speaker = speaker;
    this.d = deps;
  }

  get position() {
    return this.playing && !this.held ? this.anchor.pos + (Date.now() - this.anchor.at) / 1000 : this.anchor.pos;
  }
  /** Linked by us to play along. */
  has(id: string) {
    return this.members.some((m) => m.id === id);
  }

  private report(extra: { ended?: boolean; lost?: boolean } = {}) {
    // An AirPlay speaker does not say its volume: it shows as full until it is set.
    const volume = this.volume ?? (this.speaker.kind === 'airplay' ? 100 : null);
    this.d.report({ playing: this.playing, positionMs: Math.round(Math.max(0, this.position) * 1000), volume: this.speaker.kind === 'roku' ? null : volume, ...extra });
  }
  private setPos(pos: number, playing = this.playing) {
    this.anchor = { pos: Math.max(0, pos), at: Date.now() };
    this.playing = playing;
    this.held = false;
    this.lastRead = null;
  }
  // A move made on purpose (a song starting, a seek): the furthest point
  // starts over, and a playing clock is held until the speaker is heard there.
  private moveTo(pos: number, playing = this.playing) {
    this.reached = Math.max(0, pos);
    this.setPos(pos, playing);
    this.held = playing;
  }

  // Commands run one at a time, so a second one never gets in between the
  // steps of a seek or a start still on its way. What the poll decides goes
  // through the same line (see auto()).
  private run<T>(what: string, fn: () => Promise<T>): Promise<T> {
    this.cmdSeq += 1;
    this.cmds += 1;
    const done = this.ops.then(fn).finally(() => { this.cmds -= 1; });
    this.ops = done.then(() => {}, (e: Error) => this.d.log(`${this.speaker.name}: ${what} failed: ${e.message}`));
    return done;
  }
  // What the poll decided from a reading, run in the command line, and only
  // if nothing was asked for since that reading: a command that came in
  // first already moved on (or away), and the stale reading must not let go
  // of the new song.
  private auto(seq: number, tr: Transport, fn: () => Promise<void>) {
    this.ops = this.ops.then(async () => {
      if (seq !== this.cmdSeq || tr !== this.transport) return;
      await fn();
    }).catch((e: Error) => this.d.log(`${this.speaker.name}: ${e.message}`));
    return this.ops;
  }

  // --- what the server asks ---------------------------------------------------

  play(url: string, meta: PlayMeta, startAt: number) {
    return this.run('play', async () => {
      if (!this.transport) this.transport = this.d.transport(this.speaker);
      await this.formGroup();
      this.starting = true;
      try {
        this.duration = meta.duration ?? 0;
        this.moveTo(startAt, true);
        const t0 = Date.now();
        await this.transport.play(url, meta, startAt);
        this.d.log(`${this.speaker.name}: playing ${meta.title ?? ''} from ${Math.round(startAt)}s after ${Date.now() - t0} ms`);
        this.moveTo(startAt, true);
      } catch (e) {
        this.setPos(startAt, false);
        throw e;
      } finally {
        this.starting = false;
      }
      this.foreignReads = 0;
      this.unanswered = 0;
      this.startPolling();
    });
  }
  pause() {
    return this.run('pause', async () => {
      if (!this.transport) return;
      // The poll must not set the clock by a reading taken while the device
      // is still changing over.
      this.busyUntil = Date.now() + 2000;
      await this.transport.pause();
      this.setPos(this.position, false);
    });
  }
  resume() {
    return this.run('resume', async () => {
      if (!this.transport) throw new Error(`${this.speaker.name} has nothing to carry on with`);
      this.busyUntil = Date.now() + 2000;
      await this.transport.resume();
      this.setPos(this.position, true);
      this.held = true;
      this.startPolling();
    });
  }
  seek(pos: number) {
    return this.run('seek', async () => {
      if (!this.transport) return;
      // Readings taken mid-seek are the old position: the poll is held off
      // until the transport is done (BluOS checks the landing itself) or 8 s.
      this.busyUntil = Date.now() + 8000;
      this.moveTo(pos);
      try {
        await this.transport.seek(pos);
        this.moveTo(pos);
      } finally {
        this.busyUntil = 0;
      }
    });
  }
  /** The music moved elsewhere: the speaker goes quiet and its group is let go. */
  stop() {
    return this.run('stop', () => this.quiet());
  }
  private async quiet() {
    this.stopPolling();
    await this.dissolveGroup();
    const t = this.transport;
    this.transport = null;
    if (t) {
      await t.stop().catch(() => {});
      t.close();
    }
    this.setPos(this.position, false);
  }
  // Another app took the speaker: it is let go of WITHOUT touching it (no
  // stop, no unlinking of the group: the other app plays on all of it now).
  private async lose(by: string) {
    this.d.log(`${this.speaker.name}: taken by ${by}; Slopify lets go without stopping it`);
    this.foreignReads = 0;
    this.stopPolling();
    this.members = []; // still linked for the other app: not ours to unlink
    this.transport?.close();
    this.transport = null;
    this.setPos(this.position, false);
    this.report({ lost: true });
  }
  // The server is stopping, or the plugin is. Only a speaker still playing
  // OUR stream is stopped; one another app took over (Spotify on the group)
  // is left exactly as it is, group links included. A restart used to stop
  // Spotify on a whole group Slopify had played on earlier and still thought
  // it had.
  async shutdown() {
    this.stopPolling();
    const t = this.transport;
    const s = t ? await t.status().catch(() => null) : null;
    if (s && foreign(s, true)) {
      this.d.log(`${this.speaker.name}: plays ${s.serviceName || s.service} now; left alone`);
      this.members = [];
      t?.close();
      this.transport = null;
      return;
    }
    await this.ops.catch(() => {});
    await this.quiet();
  }

  // --- volume ---------------------------------------------------------------------

  setVolume(level: number) {
    return this.run('volume', async () => {
      this.volume = level100(level);
      // The poll must not fight the value just set: what the speaker reports
      // back is ignored for a moment (the device also takes a beat, and BluOS
      // briefly reads 0 mid-change).
      this.volumeHeldUntil = Date.now() + 2000;
      if (!this.grouped()) {
        if (this.transport) await this.transport.setVolume(this.volume);
        return;
      }
      // A group: its level is its loudest speaker, and a change scales every
      // speaker by the same ratio, so the household's balance (one speaker
      // quieter, one muted at 0) survives. Every speaker used to be set to the
      // same number, which woke a speaker muted on purpose. The levels a drag
      // started from are kept for the whole drag, so rounding at a low level
      // cannot flatten the balance on the way back up.
      const now = Date.now();
      if (!this.balance || now - this.balance.at > 3000) {
        const levels = await this.groupLevels();
        this.balance = { at: now, top: Math.max(0, ...levels.map((x) => x.level ?? 0)), levels };
      }
      this.balance.at = now;
      const { top, levels } = this.balance;
      const L = this.volume;
      const to = levels.map(({ sp, level }) => ({ sp, level, next: level == null || top <= 0 ? L : Math.round((level * L) / top) }));
      this.d.log(`${this.speaker.name}: group volume ${L} (${to.map((x) => `${x.sp.name} ${x.level ?? '?'}->${x.next}`).join(', ')})`);
      await Promise.all(to.filter(({ sp }) => sp.id === this.speaker.id || this.has(sp.id))
        .map(({ sp, next }) => this.member(sp, new BluOSTransport(sp).setOwnVolume(next)).catch(() => {})));
    });
  }
  private grouped() {
    return this.speaker.kind === 'bluos' && this.members.length > 0;
  }
  /** Each speaker's own level (the leader first). */
  private groupLevels() {
    return Promise.all([this.speaker, ...this.members].map(async (sp) => ({ sp, level: await this.member(sp, new BluOSTransport(sp).ownVolume()).catch(() => null) })));
  }

  // --- the group ---------------------------------------------------------------------

  // The speaker's group plays along: each member is taken out of any other
  // BluOS group and linked to this one. Only the picked speaker is ever taken
  // from something else: a member busy with other music (its own input,
  // Spotify, someone else's Slopify) is left alone.
  private async formGroup() {
    const leader = this.speaker;
    if (leader.kind !== 'bluos') return;
    const lt = this.transport as BluOSTransport;
    const group = this.d.group();
    // Who stays is the household's group: a member a round of discovery
    // missed is still linked and playing (one that stops answering is the
    // poll's to drop). Who joins has to be on the network, and not have just
    // stopped answering (trying it again costs every command ~3 s).
    for (const m of this.members.filter((m) => !group.ids.has(m.id))) await this.unlink(m);
    // The leader leaves any other group and drops followers it should not
    // have, but keeps the members it already has: picking the same speaker
    // again used to unlink them all, and only newcomers were added back, so
    // the members it had went silent.
    const stay = new Set(this.members.map((m) => `${m.host}:${m.port}`));
    await lt.standAlone(stay).catch((e: Error) => this.d.log(`group: ${leader.name} stand alone: ${e.message}`));
    for (const m of group.found.filter((m) => m.kind === 'bluos' && !this.has(m.id) && !this.isDown(m.id))) {
      this.down.delete(m.id);
      if (await this.d.busy(m)) {
        this.d.log(`group: ${m.name} is playing something else; ${leader.name} plays without it`);
        continue;
      }
      try {
        await this.d.take(m);
        await new BluOSTransport(m).standAlone().catch(() => {});
        await lt.addSlave(m.host, m.port);
        this.members.push(m);
        this.d.log(`group: ${m.name} joins ${leader.name}`);
      } catch (e) {
        this.d.log(`group: could not add ${m.name} to ${leader.name}: ${(e as Error).message}`);
      }
    }
  }
  private async unlink(m: Speaker) {
    if (this.speaker.kind === 'bluos' && this.transport) await (this.transport as BluOSTransport).removeSlave(m.host, m.port).catch(() => {});
    this.members = this.members.filter((x) => x.id !== m.id);
  }
  private async dissolveGroup() {
    for (const m of [...this.members]) await this.unlink(m);
  }
  /** A member is wanted for something else: it leaves the group, the rest plays on. */
  dropMember(id: string) {
    const m = this.members.find((x) => x.id === id);
    if (!m) return Promise.resolve();
    this.ops = this.ops.then(() => this.unlink(m)).catch(() => {});
    return this.ops;
  }
  // A member that stopped answering (switched off, off the WiFi) leaves the
  // music. Kept, every call to it took ~3 s to fail (EHOSTUNREACH), so each
  // command and poll waited on it, and the leader, resumed with a member
  // missing, played 5 s and stopped. Two misses in a row, and only for "not
  // there" errors: a busy BluOS hanging up is not one.
  private isDown(id: string) {
    const d = this.down.get(id);
    return !!d && Date.now() - d.at < DOWN_RETRY_MS;
  }
  /** The list of speakers changed. A dropped member that discovery lost and has now found again may join again. */
  speakersChanged(ids: Set<string>) {
    for (const [id, d] of this.down) {
      if (!ids.has(id)) d.lost = true;
      else if (d.lost) this.down.delete(id);
    }
  }
  private async member<T>(sp: Speaker, call: Promise<T>): Promise<T> {
    if (sp.id === this.speaker.id) return call;
    try {
      const v = await call;
      this.misses.delete(sp.id);
      return v;
    } catch (e) {
      if (UNREACHABLE.test(errorText(e))) {
        const n = (this.misses.get(sp.id) ?? 0) + 1;
        this.misses.set(sp.id, n);
        if (n >= 2) this.dropUnreachable(sp, errorText(e).trim());
      }
      throw e;
    }
  }
  private dropUnreachable(m: Speaker, why: string) {
    if (!this.has(m.id)) return;
    this.misses.delete(m.id);
    this.down.set(m.id, { at: Date.now(), lost: false });
    // Out of the list now, so nothing that comes after waits on it; the
    // leader is told in the background.
    this.members = this.members.filter((x) => x.id !== m.id);
    this.d.log(`group: ${m.name} stopped answering (${why}); ${this.speaker.name} plays on without it`);
    if (this.speaker.kind === 'bluos' && this.transport) void (this.transport as BluOSTransport).removeSlave(m.host, m.port).catch(() => {});
    this.balance = null;
  }

  // --- following the speaker -------------------------------------------------------

  // Follow the speaker's own clock; say when a song ends; notice when
  // someone paused or stopped it from the speaker's own app.
  private startPolling() {
    this.stopPolling();
    // BluOS only reports whole seconds, so it is asked four times a second
    // to catch the moment each second ticks over (see tick()).
    const every = this.speaker.kind === 'bluos' ? 250 : this.speaker.kind === 'upnp' ? 500 : 1000;
    this.timer = setInterval(() => {
      if (this.ticking) return;
      this.ticking = true;
      this.tick().catch(() => {}).finally(() => { this.ticking = false; });
    }, every);
    this.timer.unref();
  }
  private stopPolling() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  // Held (see `held`): the clock is let go once the speaker's counter moves
  // on from where it was sent. A whole-second counter stepping up by one
  // between two readings pins that moment to half a poll; a finer one (Cast)
  // is heard once it is past the spot. Never heard in 15 s: its reading wins.
  private release(s: Status, readAt: number) {
    const target = this.anchor.pos;
    const prev = this.lastRead;
    this.lastRead = { pos: s.position, at: readAt };
    this.lengthFrom(s.duration);
    let heard = false;
    if (s.playing && s.coarse) {
      if (prev && s.position === prev.pos + 1 && s.position >= Math.round(target) + 1 && readAt - prev.at < 1500) {
        this.anchor = { pos: s.position, at: (prev.at + readAt) / 2 };
        heard = true;
      } else if (s.position >= Math.round(target) + 2) {
        this.anchor = { pos: s.position + 0.5, at: readAt };
        heard = true;
      }
    } else if (s.playing && s.position > target + 0.2) {
      this.anchor = { pos: s.position, at: readAt };
      heard = true;
    }
    if (heard) this.held = false;
    else if (Date.now() - this.anchor.at > 15000) {
      this.setPos(s.position, s.playing);
      heard = true;
    }
    if (heard) {
      this.lastTick = Date.now();
      this.report();
    }
  }
  // The library knows how long a song is. A BluOS speaker only guesses from
  // the file size (a song of 121 s: 4.49 MB at 128 kbps read as 280 s), and
  // the end of the song then looked like a stop halfway through: paused, not
  // the next song.
  private lengthFrom(speaker: number | undefined) {
    if (!this.duration && speaker && speaker > 0) this.duration = speaker;
  }
  /** One reading of the speaker. */
  async tick() {
    if (!this.transport || this.starting || this.cmds) return;
    if (Date.now() < this.busyUntil) return;
    const t0 = Date.now();
    const seq = this.cmdSeq;
    const tr = this.transport;
    if (this.playing) this.reached = Math.max(this.reached, this.position);
    let s: Status;
    try {
      s = await tr.status();
      this.unanswered = 0;
    } catch (e) {
      // One missed reading is WiFi. A speaker that is not there three times
      // in a row went away (switched off at the wall): it is let go of, so
      // the music can carry on elsewhere. Some transports say so themselves.
      if (!UNREACHABLE.test(errorText(e)) || ++this.unanswered < 3) throw e;
      s = { playing: false, state: 'IDLE', position: 0, duration: 0, volume: null, gone: true };
    }
    if (Date.now() < this.busyUntil) return; // a seek or a pause started while we read: stale
    if (seq !== this.cmdSeq || this.cmds) return; // a command came in while we read: so is this
    const readAt = (t0 + Date.now()) / 2;
    // The speaker's own volume is shown (someone used the dial or its app),
    // but never a muted reading and never right after we set it.
    if (this.grouped()) {
      // A group reads as its loudest speaker (each speaker's own level, once
      // a second): the leader's own level is only one of them.
      if (Date.now() > this.volumeHeldUntil && Date.now() - this.groupReadAt > 1000) {
        this.groupReadAt = Date.now();
        const levels = (await this.groupLevels()).map((x) => x.level).filter((v): v is number => v != null);
        if (levels.length && Date.now() > this.volumeHeldUntil) this.volume = Math.max(...levels);
      }
    } else if (typeof s.volume === 'number' && !s.muted && Date.now() > this.volumeHeldUntil) this.volume = s.volume;
    // The transport lost the device under us (socket error, the receiver
    // hung up): it is let go of cleanly, never started again on a dead connection.
    if (s.gone) {
      await this.auto(seq, tr, async () => {
        await this.quiet();
        this.report({ lost: true });
      });
      return;
    }
    // Another app took the speaker (Spotify, AirPlay, its own app): what it
    // plays is no longer our stream. Twice in a row, so a reading from the
    // moment our own stream starts never counts.
    this.foreignReads = foreign(s) ? this.foreignReads + 1 : 0;
    if (this.foreignReads >= 2) {
      await this.auto(seq, tr, () => this.lose(s.serviceName || s.service || 'another app'));
      return;
    }
    // A jump back from somewhere short of the end is a scrub (in the
    // speaker's own app): the furthest point starts over there. Only the
    // end's reset to 0 is kept.
    if (this.duration > 0 && this.reached < this.duration - 5 && s.position + 10 < this.reached) this.reached = s.position;
    const got = Math.max(this.position, this.reached);
    const nearEnd = this.duration > 0 && got >= this.duration - 3;
    // 'ended' is only believed near the end: Cast reports FINISHED for a stop
    // from outside too, and going on to the next song on that would start a
    // speaker again that someone just silenced. Anything else is a stop from outside.
    const atEnd = this.duration > 0 && (got >= this.duration - 5 || got >= this.duration * 0.95);
    if (s.ended && !atEnd && this.duration > 0) {
      await this.auto(seq, tr, async () => {
        await this.quiet();
        this.report({ lost: true });
      });
      return;
    }
    const idle = s.state === 'IDLE' || s.state === 'stop';
    // The song ran out: the speaker says so, or it stopped by itself within a
    // few seconds of the end of what we know the song to be (BluOS says
    // 'stop', the rest 'IDLE'), so an end whose flag was missed still counts.
    if (s.ended || (idle && this.playing && nearEnd)) {
      await this.auto(seq, tr, async () => {
        // Nothing more is read until the server says what comes next.
        this.stopPolling();
        this.setPos(this.duration || this.position, false);
        this.report({ ended: true });
      });
      return;
    }
    if (idle) {
      // Stopped from the speaker itself (or the stream failed): shown paused where it was.
      if (this.playing) {
        this.d.log(`${this.speaker.name}: stopped at ${Math.round(this.position)}s of ${Math.round(this.duration)}s (reached ${Math.round(this.reached)}s), not the end: paused`);
        this.setPos(this.position, false);
        this.report();
      }
      return;
    }
    if (this.held) {
      this.release(s, readAt);
      // Still waiting: the once-a-second report goes on (the volume).
      if (this.held && Date.now() - this.lastTick >= 1000) {
        this.lastTick = Date.now();
        this.report();
      }
      return;
    }
    // Lyrics follow this clock, so it has to match what is coming out of the
    // speaker to a fraction of a second.
    if (s.playing !== this.playing) {
      this.setPos(s.position + (s.coarse && s.playing ? 0.5 : 0), s.playing);
      this.lastTick = 0;
    } else if (s.coarse && s.playing) {
      // A whole-second clock reports the floor of the true position. When it
      // steps up by one between two readings, that second began between
      // them: the clock is set there (right to half the poll's interval).
      // Otherwise only a reading the clock cannot explain (a stall, a seek
      // landing elsewhere) moves it, to the middle of the reported second.
      const prev = this.lastRead;
      const pos = this.position;
      if (prev && s.position === prev.pos + 1) this.anchor = { pos: s.position, at: (prev.at + readAt) / 2 };
      else if (pos < s.position - 0.25 || pos >= s.position + 1.25) this.setPos(s.position + 0.5, true);
      this.lastRead = { pos: s.position, at: readAt };
    } else if (Math.abs(s.position - this.position) > 0.75) this.setPos(s.position, s.playing);
    this.lengthFrom(s.duration);
    // Said every second while playing, as a device of the account's own does.
    const now = Date.now();
    if (now - this.lastTick >= 1000) {
      this.lastTick = now;
      this.report();
    }
  }
}

// Strict on purpose: it takes a service name AND a stream address that is
// not ours (Spotify reports 'Spotify:spotify_pcm01:...'); a speaker that
// reports nothing about our own stream can never look taken.
function foreign(s: Status, whateverItDoes = false) {
  return (whateverItDoes || s.state === 'play' || s.state === 'stream') && !!s.service && !/^(url)?$/i.test(s.service) && !!s.streamUrl && !s.streamUrl.includes(OURS);
}
