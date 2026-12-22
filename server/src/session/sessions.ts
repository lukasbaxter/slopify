// Each account's play session, owned here: what is playing, where in it,
// the queue, which device makes the sound. Devices send what the listener
// wants and play what the session says; none of them has queue rules of
// its own (queue.ts has them, once).
//
// Two things keep this honest on a bad connection:
//  - For "what is playing and where", the device making the sound is right.
//    It reports, the session follows.
//  - When anyone else moves the playback (another device presses Next), the
//    session's controlSeq goes up, and the playing device obeys. A report
//    it made before it saw that command is ignored.
// The playing device gets the songs coming up along with the current one,
// so it keeps playing by itself while the server is out of reach.
//
// What the server lines up by itself (autoplay, smart shuffle, a station) is
// picked by its own rules at once, so the music never waits. When a plugin
// picks songs too, it is asked at the same time, and if it answers soon its
// picks take the place of the rules' ones that have not played yet.
import type { Db } from '../core/db.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import type { Library } from '../library/library.ts';
import type { Mixer, Seed } from '../reco/mixer.ts';
import type { Pickers } from '../reco/pickers.ts';
import type { Likes } from '../user/likes.ts';
import type { Playlists } from '../user/playlists.ts';
import type { Plays } from '../user/plays.ts';
import type { Prefs } from '../user/prefs.ts';
import * as Q from './queue.ts';

export interface DeviceInfo { id: string; name: string; kind: 'web' | 'phone' | 'desktop' | 'tv' | 'speaker' | 'service'; canPlay: boolean }
/** More about a device the server plays on itself: what it is, and its volume (0 to 100; null: it has none to set). */
export interface DeviceExtra { model?: string; volume?: number | null }
export type ListedDevice = DeviceInfo & DeviceExtra & { active: boolean };
export type Sleep = { at: number } | { afterCurrent: true } | null;
export interface Context { kind: 'album' | 'playlist' | 'artist' | 'liked' | 'library' | 'tracks' | 'radio'; id: string | null; name: string | null }
export type ShuffleMode = 'off' | 'on' | 'smart';
export type Source =
  | { kind: 'album' | 'playlist' | 'artist'; id: string }
  | { kind: 'liked' | 'library' }
  | { kind: 'radio'; seed: Seed; fresh?: boolean | undefined }
  | { kind: 'tracks'; ids: string[]; name?: string | undefined };
export interface Report {
  entryId: string | null; positionMs: number; playing: boolean; controlSeq?: number | undefined;
  /** From a device the server plays on itself: its clock was set anew, so every device is told, however small the step. */
  moved?: boolean | undefined;
}

/** Songs sent along after the current one. */
const UP_NEXT = 20;
/** How many songs "Shuffle All" puts in the queue at a time. */
const LARGE_PICK = 250;
/** With fewer songs than this left after the current one, more are lined up. */
const LOW_WATER = 2;
/** How many songs autoplay adds at a time. */
const AUTOPLAY = 25;
/** A device with no connection that has not reported for this long is offline. */
const ONLINE_MS = 30_000;
/** A session whose playing device went offline is shown as paused after this. */
const GONE_MS = 30_000;
/** Between reports, at most this much counts as listening (a sleeping phone, a dropped connection). */
const MAX_GAP_MS = 15_000;
/** A song counts as played once this much of it was heard. */
const PLAYED_AFTER_MS = 8000;
/** Near the end counts as played to the end: the last seconds are often a fade. */
const ENDED_WITHIN_MS = 10_000;
/** "Previous" goes to the song before only this close to the start; later it restarts the song. */
const RESTART_AFTER_MS = 3000;

interface Listen {
  entryId: string; trackId: string; origin: Q.Origin; startedAt: number; playedMs: number; positionMs: number;
  lastSeen: number; playing: boolean; logged: boolean; eventId: string; shuffled: boolean; context: Context | null; client: string;
}
interface Known {
  info: DeviceInfo;
  /** Its live connections. A device with one is online. */
  sockets: Set<Listener>;
  /** When it last reported without a live connection; it counts as online for a while after. */
  reportedAt: number;
  /** When it was last heard from at all. */
  lastSeen: number;
}
interface Live {
  queue: Q.Queue;
  rev: number;
  playing: boolean;
  positionMs: number;
  at: number;
  controlSeq: number;
  context: Context | null;
  sleep: Sleep;
  device: DeviceInfo | null;
  /** The queue's entries as last saved, to save them only when they changed. */
  savedEntries: Q.Entry[] | null;
  savedAt: number;
  listen: Listen | null;
  devices: Map<string, Known>;
  goneTimer: NodeJS.Timeout | null;
}
export type Listener = (message: { type: 'session'; session: SessionView } | { type: 'devices'; devices: ListedDevice[] }) => void;
interface Shared { info: DeviceInfo; extra: DeviceExtra; open: (userId: string) => Listener; links: Map<string, { close: () => void }> }
export type SessionView = ReturnType<Sessions['view']>;

export class Sessions {
  private readonly db: Db;
  private readonly library: Library;
  private readonly likes: Likes;
  private readonly playlists: Playlists;
  private readonly plays: Plays;
  private readonly prefs: Prefs;
  private readonly mixer: Mixer;
  private readonly now: () => number;
  private readonly random: Q.Random;
  private readonly live = new Map<string, Live>();
  private readonly pickers: Pickers | null;
  /** The latest question put to a plugin, by listener and kind: the answer to an older one is dropped. */
  private readonly asked = new Map<string, number>();
  private questions = 0;
  /** Devices the server plays on itself (see share). */
  private readonly shared = new Map<string, Shared>();

  constructor(deps: { db: Db; library: Library; likes: Likes; playlists: Playlists; plays: Plays; prefs: Prefs; mixer: Mixer; pickers?: Pickers; now: () => number; random?: Q.Random }) {
    this.pickers = deps.pickers ?? null;
    this.db = deps.db;
    this.library = deps.library;
    this.likes = deps.likes;
    this.playlists = deps.playlists;
    this.plays = deps.plays;
    this.prefs = deps.prefs;
    this.mixer = deps.mixer;
    this.now = deps.now;
    this.random = deps.random ?? Math.random;
  }

  /** Whether anyone is playing music right now, on a device that is still there. */
  listening(): boolean {
    for (const s of this.live.values()) if (s.playing && this.online(s, s.device?.id)) return true;
    return false;
  }

  /** The server's clock, for devices to line theirs up with. */
  clock() {
    return this.now();
  }

  // --- state ---------------------------------------------------------------

  private of(userId: string): Live {
    let s = this.live.get(userId);
    if (s) return s;
    const row = this.db.get<{ state: string; entries: string; updated_at: number }>(
      'SELECT state, entries, updated_at FROM sessions WHERE user_id = ?', userId);
    const saved = row ? (JSON.parse(row.state) as Partial<Live> & { index: number; repeat: Q.Repeat; shuffle: boolean; unshuffled: string[] | null; smart?: boolean }) : null;
    const entries: Q.Entry[] = row ? JSON.parse(row.entries) : [];
    s = {
      queue: saved ? { entries, index: saved.index, repeat: saved.repeat, shuffle: saved.shuffle, unshuffled: saved.unshuffled, smart: !!saved.smart } : Q.emptyQueue(),
      rev: saved?.rev ?? 0,
      // Nothing is playing after a restart until a device says it is. Where
      // it had got to by the last save is where it stands.
      playing: false,
      positionMs: saved ? (saved.positionMs ?? 0) + (saved.playing ? Math.max(0, row!.updated_at - (saved.at ?? row!.updated_at)) : 0) : 0,
      at: this.now(),
      controlSeq: saved?.controlSeq ?? 0,
      context: saved?.context ?? null,
      sleep: saved?.sleep ?? null,
      device: saved?.device ?? null,
      savedEntries: entries,
      savedAt: row?.updated_at ?? 0,
      listen: null,
      devices: new Map(),
      goneTimer: null,
    };
    s.savedEntries = s.queue.entries;
    this.live.set(userId, s);
    for (const d of this.shared.values()) d.links.set(userId, this.connect(userId, d.info, d.open(userId)));
    return s;
  }

  private save(userId: string, s: Live) {
    const state = JSON.stringify({
      index: s.queue.index, repeat: s.queue.repeat, shuffle: s.queue.shuffle, unshuffled: s.queue.unshuffled, smart: s.queue.smart,
      rev: s.rev, playing: s.playing, positionMs: s.positionMs, at: s.at, controlSeq: s.controlSeq,
      context: s.context, sleep: s.sleep, device: s.device,
    });
    const now = this.now();
    if (s.savedEntries !== s.queue.entries || !s.savedAt) {
      this.db.run(
        `INSERT INTO sessions (user_id, state, entries, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, entries = excluded.entries, updated_at = excluded.updated_at`,
        userId, state, JSON.stringify(s.queue.entries), now,
      );
      s.savedEntries = s.queue.entries;
    } else {
      this.db.run('UPDATE sessions SET state = ?, updated_at = ? WHERE user_id = ?', state, now, userId);
    }
    s.savedAt = now;
  }

  private online(s: Live, deviceId: string | undefined | null): Known | null {
    const d = deviceId ? s.devices.get(deviceId) : null;
    return d && (d.sockets.size > 0 || this.now() - d.reportedAt < ONLINE_MS) ? d : null;
  }

  private duration(trackId: string | undefined): number | null {
    if (!trackId) return null;
    return this.db.get<{ d: number }>('SELECT duration_ms AS d FROM tracks WHERE id = ?', trackId)?.d ?? null;
  }

  private current(s: Live): Q.Entry | null {
    return s.queue.entries[s.queue.index] ?? null;
  }

  /** Where the current song is now. */
  private position(s: Live): number {
    if (!s.playing) return s.positionMs;
    const length = this.duration(this.current(s)?.trackId);
    const p = s.positionMs + Math.max(0, this.now() - s.at);
    return length ? Math.min(p, length) : p;
  }

  /**
   * A playing device that went offline keeps playing by itself, and will
   * say where it got to when it is back. Until then, after a while, the
   * session stops claiming that music is playing.
   */
  private settle(userId: string, s: Live) {
    if (!s.playing || !s.device) return;
    const d = s.devices.get(s.device.id);
    if (d && d.sockets.size > 0) return;
    const lastSeen = d?.lastSeen ?? s.at;
    if (this.now() - lastSeen < GONE_MS) return;
    s.positionMs = Math.min(s.positionMs + Math.max(0, lastSeen - s.at), this.duration(this.current(s)?.trackId) ?? Infinity);
    s.at = this.now();
    s.playing = false;
    this.listened(userId, s, null);
    this.changed(userId, s);
  }

  /** The change is done: count it, keep it, tell the account's devices. */
  private changed(userId: string, s: Live): SessionView {
    this.extend(userId, s);
    s.rev++;
    this.save(userId, s);
    const session = this.view(userId);
    for (const d of s.devices.values()) for (const send of d.sockets) send({ type: 'session', session });
    return session;
  }

  /** A change to the playback that the playing device has to follow. */
  private steered(userId: string, s: Live): SessionView {
    s.controlSeq++;
    s.at = this.now();
    return this.changed(userId, s);
  }

  private tellDevices(userId: string, s: Live) {
    const devices = this.devices(userId);
    for (const d of s.devices.values()) for (const send of d.sockets) send({ type: 'devices', devices });
  }

  // --- reading -------------------------------------------------------------

  private entryDocs(entries: Q.Entry[]) {
    const tracks = new Map(this.library.tracks([...new Set(entries.map((e) => e.trackId))]).map((t) => [t.id, t]));
    // A song whose file has gone since is left out.
    return entries.flatMap((e) => (tracks.has(e.trackId) ? [{ id: e.id, origin: e.origin, track: tracks.get(e.trackId)! }] : []));
  }

  view(userId: string) {
    const s = this.of(userId);
    this.settle(userId, s);
    const [current, ...upNext] = this.entryDocs(Q.plan(s.queue, UP_NEXT + 1));
    const playing = this.current(s);
    // The first of the plan is the current entry unless its file has gone.
    const has = !!current && current.id === playing?.id;
    return {
      rev: s.rev,
      playing: s.playing && has,
      positionMs: Math.round(this.position(s)),
      at: this.now(),
      serverTime: this.now(),
      controlSeq: s.controlSeq,
      repeat: s.queue.repeat,
      shuffle: (s.queue.smart ? 'smart' : s.queue.shuffle ? 'on' : 'off') as ShuffleMode,
      context: s.context,
      sleep: s.sleep,
      device: s.device ? { ...s.device, online: !!this.online(s, s.device.id) } : null,
      current: has ? current : null,
      upNext: has ? upNext : current ? [current, ...upNext] : [],
      length: s.queue.entries.length,
      index: s.queue.index,
    };
  }

  queue(userId: string, offset: number, limit: number) {
    const s = this.of(userId);
    return { items: this.entryDocs(s.queue.entries.slice(offset, offset + limit)), total: s.queue.entries.length, index: s.queue.index };
  }

  devices(userId: string): ListedDevice[] {
    const s = this.of(userId);
    return [...s.devices.values()]
      .filter((d) => this.online(s, d.info.id))
      .map((d) => ({ ...d.info, active: d.info.id === s.device?.id, ...this.shared.get(d.info.id)?.extra }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  // --- devices -------------------------------------------------------------

  private seen(userId: string, s: Live, info: DeviceInfo, byRequest: boolean): Known {
    // No device of an account's own can pass for one the server plays on.
    const shared = this.shared.get(info.id);
    if (shared && shared.info !== info) throw badRequest('Another device has that id');
    let d = s.devices.get(info.id);
    const wasOnline = !!this.online(s, info.id);
    const renamed = !!d && (d.info.name !== info.name || d.info.kind !== info.kind || d.info.canPlay !== info.canPlay);
    if (!d) s.devices.set(info.id, (d = { info, sockets: new Set(), reportedAt: 0, lastSeen: this.now() }));
    d.info = info;
    d.lastSeen = this.now();
    if (byRequest) d.reportedAt = this.now();
    if (s.device?.id === info.id) s.device = info;
    // Forget devices long gone, so the list cannot grow without end.
    for (const [id, other] of s.devices) {
      if (!other.sockets.size && this.now() - other.lastSeen > 24 * 3_600_000 && id !== s.device?.id) s.devices.delete(id);
    }
    if (!wasOnline || renamed) queueMicrotask(() => this.tellDevices(userId, s));
    return d;
  }

  /** A device's live connection. Returns what to call when it reports and when it closes. */
  connect(userId: string, info: DeviceInfo, send: Listener) {
    const s = this.of(userId);
    const d = this.seen(userId, s, info, false);
    d.sockets.add(send);
    if (s.goneTimer && s.device?.id === info.id) {
      clearTimeout(s.goneTimer);
      s.goneTimer = null;
    }
    send({ type: 'session', session: this.view(userId) });
    send({ type: 'devices', devices: this.devices(userId) });
    return {
      report: (report: Report) => void this.report(userId, info, report, false),
      close: () => {
        d.sockets.delete(send);
        d.lastSeen = this.now();
        if (d.sockets.size) return;
        this.tellDevices(userId, s);
        if (s.device?.id === info.id && s.playing) {
          // It may only have lost its connection; give it time to come back.
          s.goneTimer = setTimeout(() => this.settle(userId, s), GONE_MS + 1000);
          s.goneTimer.unref();
        }
      },
    };
  }

  /**
   * A device the server plays on itself (a network speaker, by way of a
   * plugin): every account has it among its devices. `open` is asked once
   * per account for what to tell about that account's session, as a device
   * of its own is told over its connection; what the device plays is said
   * with `report`. Returns how to change what is shown of it, and how to
   * take it away again.
   */
  share(info: DeviceInfo, extra: DeviceExtra, open: (userId: string) => Listener) {
    if (this.shared.has(info.id)) throw new Error(`There is a device "${info.id}" already`);
    const d: Shared = { info, extra, open, links: new Map() };
    this.shared.set(info.id, d);
    for (const userId of [...this.live.keys()]) d.links.set(userId, this.connect(userId, info, open(userId)));
    return {
      show: (next: DeviceExtra) => {
        d.extra = next;
        for (const [userId, s] of this.live) this.tellDevices(userId, s);
      },
      withdraw: () => {
        this.shared.delete(info.id);
        for (const link of d.links.values()) link.close();
        d.links.clear();
      },
    };
  }

  // --- what the playing device says ------------------------------------------

  /** Counts the listening, and writes it down when the song is left. `next`: what the device is on now. */
  private listened(userId: string, s: Live, next: { entry: Q.Entry; positionMs: number; playing: boolean } | null) {
    const now = this.now();
    const l = s.listen;
    if (l?.playing) l.playedMs += Math.min(MAX_GAP_MS, Math.max(0, now - l.lastSeen));
    // The same song from the top again after a while (repeat one) is a new listen.
    const again = !!l && !!next && l.entryId === next.entry.id && next.positionMs < RESTART_AFTER_MS && l.positionMs >= PLAYED_AFTER_MS && l.playedMs >= PLAYED_AFTER_MS;
    if (l && (!next || next.entry.id !== l.entryId || again)) {
      s.listen = null;
      if (l.playedMs > 0) {
        const length = this.duration(l.trackId);
        const ended = length !== null && l.positionMs >= length - ENDED_WITHIN_MS;
        this.db.run(
          `INSERT INTO play_events (user_id, track_id, started_at, played_ms, end_ms, reason, shuffled, client)
           SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tracks WHERE id = ?)`,
          userId, l.trackId, l.startedAt, Math.round(l.playedMs), Math.round(l.positionMs),
          ended ? 'ended' : next ? 'skipped' : 'stopped', l.shuffled ? 1 : 0, l.client, l.trackId,
        );
        if (l.logged) this.db.run('UPDATE plays SET listened_ms = ? WHERE user_id = ? AND event_id = ?', Math.round(l.playedMs), userId, l.eventId);
      }
    }
    if (!next) return;
    if (!s.listen) {
      s.listen = {
        entryId: next.entry.id, trackId: next.entry.trackId, origin: next.entry.origin, startedAt: now, playedMs: 0,
        positionMs: next.positionMs, lastSeen: now, playing: next.playing, logged: false, eventId: newId(),
        shuffled: s.queue.shuffle, context: s.context, client: s.device?.name ?? '',
      };
      return;
    }
    const cur = s.listen;
    cur.positionMs = next.positionMs;
    cur.playing = next.playing;
    cur.lastSeen = now;
    if (!cur.logged && cur.playedMs >= PLAYED_AFTER_MS) {
      cur.logged = true;
      const from = cur.origin === 'context' && cur.context?.id && (cur.context.kind === 'album' || cur.context.kind === 'playlist' || cur.context.kind === 'artist')
        ? { kind: cur.context.kind, id: cur.context.id }
        : undefined;
      // What the listener chose counts towards Home; what the server added by itself does not.
      const picked = cur.origin === 'next' || cur.origin === 'queue' || (cur.origin === 'context' && cur.context?.kind === 'tracks');
      try {
        this.plays.record(userId, { trackId: cur.trackId, id: cur.eventId, listenedMs: Math.round(cur.playedMs), at: cur.startedAt, client: cur.client, from, picked });
      } catch {
        // The song was deleted while it played.
      }
    }
  }

  /**
   * From a device: what it is playing and where. From the device that makes
   * the sound, the session follows. From another one, it is taken as "I am
   * playing now" only when nothing else is.
   */
  report(userId: string, info: DeviceInfo, r: Report, byRequest = true): SessionView {
    const s = this.of(userId);
    this.seen(userId, s, info, byRequest);
    const active = s.device?.id === info.id;
    if (!active) {
      const free = !s.device || !s.playing || !this.online(s, s.device.id);
      if (!(r.playing && free && info.canPlay && r.entryId)) return this.view(userId);
      s.device = info;
    } else if (r.controlSeq !== undefined && r.controlSeq < s.controlSeq) {
      // Made before the device saw the latest command.
      return this.view(userId);
    }
    if (s.goneTimer) {
      clearTimeout(s.goneTimer);
      s.goneTimer = null;
    }
    const now = this.now();
    const before = this.current(s);
    let material = !active;

    if (r.entryId === null) {
      // It has nothing playing: the queue ran out, or it stopped.
      this.listened(userId, s, null);
      if (s.playing) material = true;
      s.playing = false;
      s.at = now;
    } else {
      const index = s.queue.entries.findIndex((e) => e.id === r.entryId);
      // An entry that is not in the queue any more: it will get the session and catch up.
      if (index < 0) return this.view(userId);
      if (index !== s.queue.index) {
        s.queue = Q.jump(s.queue, r.entryId);
        material = true;
        if ('afterCurrent' in (s.sleep ?? {}) && s.playing) {
          // The sleep timer: the song it waited for is over.
          s.sleep = null;
          s.playing = false;
          s.positionMs = 0;
          this.listened(userId, s, null);
          return this.steered(userId, s);
        }
      }
      const entry = this.current(s)!;
      if (Math.abs(this.position(s) - r.positionMs) > 1500 || s.playing !== r.playing || entry !== before || r.moved) material = true;
      s.positionMs = r.positionMs;
      s.playing = r.playing;
      s.at = now;
      this.listened(userId, s, { entry, positionMs: r.positionMs, playing: r.playing });
    }
    if (s.sleep && 'at' in s.sleep && s.sleep.at <= now) {
      s.sleep = null;
      if (s.playing) {
        s.playing = false;
        return this.steered(userId, s);
      }
      material = true;
    }
    if (material) return this.changed(userId, s);
    // Nothing anyone needs to hear about; kept now and then, for a restart.
    if (now - s.savedAt > 10_000) this.save(userId, s);
    return this.view(userId);
  }

  // --- commands --------------------------------------------------------------

  /**
   * Where to play: the device named; else the one the session is on, as long
   * as it is connected (choosing a song on a laptop changes the song on the
   * phone that is playing, it does not take the music over); else the device
   * asking. Only "transfer" moves the music.
   */
  private target(s: Live, named: string | undefined, asking: string | undefined): DeviceInfo {
    if (named) {
      const d = this.online(s, named);
      if (!d) throw conflict('That device is not connected');
      if (!d.info.canPlay) throw badRequest('That device cannot play');
      return d.info;
    }
    const playing = this.online(s, s.device?.id);
    if (playing) return playing.info;
    const own = this.online(s, asking);
    if (own?.info.canPlay) return own.info;
    throw conflict('No device to play on is connected');
  }

  private resolve(userId: string, source: Source): { ids: string[]; context: Context; made?: boolean } {
    switch (source.kind) {
      case 'album': {
        const album = this.library.album(source.id);
        return { ids: album.tracks.map((t) => t.id), context: { kind: 'album', id: album.id, name: album.title } };
      }
      case 'playlist': {
        const list = this.playlists.get(userId, source.id);
        return { ids: list.items.map((i) => i.track.id), context: { kind: 'playlist', id: list.id, name: list.name } };
      }
      case 'artist': {
        const artist = this.library.artist(source.id);
        return { ids: this.library.artistTracks(source.id, 0, Q.MAX_ENTRIES).items.map((t) => t.id), context: { kind: 'artist', id: source.id, name: artist.name } };
      }
      case 'liked':
        return { ids: this.likes.tracks(userId, 0, Q.MAX_ENTRIES).items.map((i) => i.track.id), context: { kind: 'liked', id: null, name: null } };
      case 'library':
        return {
          ids: this.mixer.anything(userId, LARGE_PICK, new Set()),
          context: { kind: 'library', id: null, name: null },
        };
      case 'tracks':
        return { ids: this.library.tracks(source.ids).map((t) => t.id), context: { kind: 'tracks', id: null, name: source.name ?? null } };
      case 'radio': {
        const radio = this.mixer.radio(userId, source.seed, source.fresh);
        return { ids: radio.trackIds, made: radio.made, context: { kind: 'radio', id: `${source.seed.kind}:${source.seed.id}`, name: radio.name } };
      }
    }
  }

  play(userId: string, asking: string | undefined, input: { source: Source; startTrackId?: string | undefined; startIndex?: number | undefined; shuffle?: boolean | undefined; deviceId?: string | undefined }) {
    const s = this.of(userId);
    const device = this.target(s, input.deviceId, asking);
    const { ids, context, made } = this.resolve(userId, input.source);
    if (!ids.length) throw notFound('song to play');
    // The whole library is a random pick already, and a station is in its own order: neither is shuffled on top.
    const asIs = input.source.kind === 'library' || input.source.kind === 'radio';
    const shuffle = asIs ? false : (input.shuffle ?? s.queue.shuffle);
    const smart = shuffle && s.queue.smart;
    let startAt = input.startIndex ?? (input.startTrackId ? ids.indexOf(input.startTrackId) : shuffle ? -1 : 0);
    if (input.startTrackId && startAt < 0) throw notFound('song in what was picked');
    if (input.startIndex !== undefined && input.startTrackId && ids[input.startIndex] !== input.startTrackId) startAt = ids.indexOf(input.startTrackId);
    s.queue = Q.start(s.queue, ids, startAt, shuffle, newId, this.random);
    s.context = context;
    if (smart) this.recommend(userId, s);
    s.device = device;
    s.playing = true;
    s.positionMs = 0;
    if (s.sleep && 'afterCurrent' in s.sleep) s.sleep = null;
    // A station the rules made just now: a plugin may know better what goes around its songs.
    if (input.source.kind === 'radio' && made && this.pickers?.can('nextSongs')) {
      const seed = input.source.seed;
      const lead = this.current(s)?.trackId ?? ids[0]!;
      this.ask(userId, 'radio', async () => this.mixer.radioAgain(userId, seed, lead, device.name), (live, got) =>
        live.context?.kind === 'radio' && live.context.id === context.id && this.swapUpcoming(live, 'context', got, true));
    } else {
      this.asked.delete(`${userId}|radio`);
    }
    return this.steered(userId, s);
  }

  /**
   * Puts a question to a plugin without waiting for it. If an answer comes,
   * and no newer question of the kind was asked since, `use` works it into
   * the session; when that changed anything, the devices are told.
   */
  private ask(userId: string, kind: 'autoplay' | 'smart' | 'radio', question: () => Promise<string[] | null>, use: (s: Live, ids: string[]) => boolean) {
    const key = `${userId}|${kind}`;
    const mine = ++this.questions;
    this.asked.set(key, mine);
    void question()
      .then((ids) => {
        if (this.asked.get(key) !== mine) return;
        this.asked.delete(key);
        const s = this.live.get(userId);
        if (s && ids?.length && use(s, ids)) this.changed(userId, s);
      })
      .catch(() => {
        // No answer, or the server is shutting down: what the rules lined up stays.
      });
  }

  /**
   * A plugin's picks take the place of what the server lined up itself and
   * has not played: its songs first, then the ones that were there, as many
   * as before at least. `only`: nothing of what was there is kept (a
   * station is the plugin's whole list).
   */
  private swapUpcoming(s: Live, origin: Q.Origin, ids: string[], only = false): boolean {
    const upcoming = s.queue.entries.filter((e, i) => i > s.queue.index && e.origin === origin);
    const gone = new Set(upcoming.map((e) => e.id));
    const staying = new Set(s.queue.entries.filter((e) => !gone.has(e.id)).map((e) => e.trackId));
    const fresh = ids.filter((id) => !staying.has(id));
    if (!fresh.length) return false;
    const next = only ? fresh : [...new Set([...fresh, ...upcoming.map((e) => e.trackId)])].slice(0, Math.max(upcoming.length, fresh.length));
    s.queue = Q.remove(s.queue, [...gone]).queue;
    s.queue = Q.add(s.queue, next.slice(0, Q.MAX_ENTRIES - s.queue.entries.length), 'end', newId, origin).queue;
    return true;
  }

  pause(userId: string) {
    const s = this.of(userId);
    if (!s.playing) return this.view(userId);
    s.positionMs = this.position(s);
    s.playing = false;
    return this.steered(userId, s);
  }

  resume(userId: string, asking: string | undefined) {
    const s = this.of(userId);
    if (!this.current(s)) throw conflict('Nothing to play');
    const device = this.target(s, undefined, this.online(s, s.device?.id) ? s.device!.id : asking);
    if (s.playing && device.id === s.device?.id) return this.view(userId);
    s.positionMs = this.position(s);
    s.device = device;
    s.playing = true;
    return this.steered(userId, s);
  }

  next(userId: string) {
    const s = this.of(userId);
    const next = Q.advance(s.queue, true);
    s.positionMs = 0;
    // Skipping plays the song it lands on, also when the music was paused.
    if (next) { s.queue = next; s.playing = true; }
    // Past the last song: it stops there.
    else s.playing = false;
    return this.steered(userId, s);
  }

  previous(userId: string) {
    const s = this.of(userId);
    if (this.position(s) <= RESTART_AFTER_MS) s.queue = Q.back(s.queue);
    s.positionMs = 0;
    // Like next: going back plays, also from a pause.
    if (this.current(s)) s.playing = true;
    return this.steered(userId, s);
  }

  seek(userId: string, positionMs: number) {
    const s = this.of(userId);
    if (!this.current(s)) throw conflict('Nothing is playing');
    s.positionMs = Math.min(positionMs, this.duration(this.current(s)!.trackId) ?? positionMs);
    return this.steered(userId, s);
  }

  setRepeat(userId: string, repeat: Q.Repeat) {
    const s = this.of(userId);
    s.queue = { ...s.queue, repeat };
    return this.changed(userId, s);
  }

  setShuffle(userId: string, mode: ShuffleMode) {
    const s = this.of(userId);
    if (mode === 'off') s.queue = Q.setShuffle(s.queue, false, this.random);
    else {
      // From smart back to plain shuffle: the recommendations go, the order stays.
      if (s.queue.smart) s.queue = Q.dropRecommended(s.queue);
      s.queue = Q.setShuffle(s.queue, true, this.random);
      if (mode === 'smart') this.recommend(userId, s);
    }
    return this.changed(userId, s);
  }

  /** Smart shuffle: mixes recommendations into what is coming up. */
  private recommend(userId: string, s: Live) {
    const wanted = Q.recommendedWanted(s.queue);
    const inQueue = new Set(s.queue.entries.map((e) => e.trackId));
    // Recommended from what is coming up, not from what has already played.
    const around = s.queue.entries.slice(Math.max(0, s.queue.index), s.queue.index + 12).map((e) => e.trackId);
    const ids = wanted ? this.mixer.continueFrom(userId, around, wanted, inQueue) : [];
    s.queue = { ...Q.insertRecommended(s.queue, ids, newId), smart: true };
    if (!wanted || !this.pickers?.can('nextSongs')) return;
    this.ask(userId, 'smart', async () => (await this.pickers!.next(userId, 'smart', around, wanted, inQueue, s.device?.name ?? ''))?.ids ?? null, (live, got) => {
      if (!live.queue.smart) return false;
      const theirs = live.queue.entries.filter((e, i) => i > live.queue.index && e.origin === 'recommended').map((e) => e.trackId);
      const plain = Q.dropRecommended(live.queue);
      const have = new Set(plain.entries.map((e) => e.trackId));
      const fresh = got.filter((id) => !have.has(id));
      if (!fresh.length) return false;
      live.queue = Q.insertRecommended(plain, [...new Set([...fresh, ...theirs])].slice(0, Math.max(theirs.length, fresh.length)), newId);
      return true;
    });
  }

  /**
   * Keeps the music going: when the queue is about to run out while
   * playing, more is lined up. After "Shuffle All", more of the library;
   * otherwise songs that go with the last ones (autoplay, which a listener
   * can turn off with the setting "autoplay": false). Not while repeating.
   */
  private extend(userId: string, s: Live) {
    if (!s.playing || !this.current(s) || s.queue.repeat !== 'off' || Q.upcomingCount(s.queue) >= LOW_WATER) return;
    const inQueue = new Set(s.queue.entries.map((e) => e.trackId));
    let ids: string[];
    let origin: Q.Origin;
    if (s.context?.kind === 'library') {
      ids = this.mixer.anything(userId, LARGE_PICK, inQueue);
      origin = 'context';
    } else {
      if (this.prefs.get(userId).autoplay === false) return;
      const last = s.queue.entries.slice(-5).map((e) => e.trackId);
      ids = this.mixer.continueFrom(userId, last, AUTOPLAY, inQueue);
      origin = 'autoplay';
      if (this.pickers?.can('nextSongs')) {
        this.ask(userId, 'autoplay', async () => (await this.pickers!.next(userId, 'continue', last, AUTOPLAY, inQueue, s.device?.name ?? ''))?.ids ?? null,
          (live, got) => this.swapUpcoming(live, 'autoplay', got));
      }
    }
    if (!ids.length) return;
    // A queue that has been playing for days: the oldest history makes room.
    const over = s.queue.entries.length + ids.length - Q.MAX_ENTRIES;
    if (over > 0) s.queue = Q.remove(s.queue, s.queue.entries.slice(0, Math.min(over, s.queue.index)).map((e) => e.id)).queue;
    s.queue = Q.add(s.queue, ids.slice(0, Q.MAX_ENTRIES - s.queue.entries.length), 'end', newId, origin).queue;
  }

  /** A song was hidden: what the server itself had lined up of it goes. */
  hide(userId: string, trackId: string) {
    const s = this.of(userId);
    const gone = s.queue.entries
      .filter((e, i) => i > s.queue.index && e.trackId === trackId && (e.origin === 'autoplay' || e.origin === 'recommended'))
      .map((e) => e.id);
    if (!gone.length) return;
    s.queue = Q.remove(s.queue, gone).queue;
    this.changed(userId, s);
  }

  transfer(userId: string, deviceId: string, play: boolean | undefined) {
    const s = this.of(userId);
    const device = this.target(s, deviceId, undefined);
    s.positionMs = this.position(s);
    s.device = device;
    s.playing = (play ?? s.playing) && !!this.current(s);
    return this.steered(userId, s);
  }

  setSleep(userId: string, sleep: Sleep) {
    const s = this.of(userId);
    if (sleep && 'at' in sleep && sleep.at <= this.now()) throw badRequest('The sleep timer must end in the future');
    s.sleep = sleep;
    return this.changed(userId, s);
  }

  add(userId: string, trackIds: string[], where: 'next' | 'end') {
    const s = this.of(userId);
    const known = new Set(this.library.tracks([...new Set(trackIds)]).map((t) => t.id));
    const ids = trackIds.filter((id) => known.has(id));
    if (!ids.length) throw notFound('track');
    const wasEmpty = !this.current(s);
    const { queue, added } = Q.add(s.queue, ids, where, newId);
    s.queue = queue;
    if (wasEmpty) {
      s.positionMs = 0;
      s.playing = false;
      s.context = null;
    }
    return { session: wasEmpty ? this.steered(userId, s) : this.changed(userId, s), entryIds: added.map((e) => e.id) };
  }

  remove(userId: string, entryIds: string[]) {
    const s = this.of(userId);
    const { queue, removedCurrent } = Q.remove(s.queue, entryIds);
    s.queue = queue;
    if (!removedCurrent) return this.changed(userId, s);
    s.positionMs = 0;
    if (!this.current(s)) s.playing = false;
    return this.steered(userId, s);
  }

  restore(userId: string, entryId: string, trackId: string, index: number) {
    const s = this.of(userId);
    this.library.track(trackId);
    s.queue = Q.restore(s.queue, { id: entryId, trackId, origin: 'queue' }, index);
    return this.changed(userId, s);
  }

  clear(userId: string) {
    const s = this.of(userId);
    s.queue = Q.clearUpcoming(s.queue);
    return this.changed(userId, s);
  }

  move(userId: string, entryId: string, to: number | 'next') {
    const s = this.of(userId);
    s.queue = to === 'next' ? Q.moveToNext(s.queue, entryId) : Q.move(s.queue, entryId, to);
    return this.changed(userId, s);
  }

  playEntry(userId: string, entryId: string, asking: string | undefined) {
    const s = this.of(userId);
    const device = this.target(s, undefined, this.online(s, s.device?.id) ? s.device!.id : asking);
    s.queue = Q.jump(s.queue, entryId);
    s.device = device;
    s.positionMs = 0;
    s.playing = true;
    return this.steered(userId, s);
  }

  /** At shutdown: what is still being listened to is written down. */
  close() {
    for (const [userId, s] of this.live) {
      if (s.goneTimer) clearTimeout(s.goneTimer);
      this.listened(userId, s, null);
      if (s.savedAt) this.save(userId, s);
    }
  }
}
