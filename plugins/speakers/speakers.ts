// The speakers as the server sees them: the ones discovery has found are
// announced as devices to play on, and what the server asks of one (play
// this song, pause, seek, be quiet) goes to that speaker's player.
import type { Output, OutputDriver, OutputsHost, OutputSong } from '../../server/src/plugins/api.ts';
import { AirPlayTransport } from './airplay.ts';
import { BluOSTransport, BridgeTransport } from './bluos.ts';
import { CastTransport } from './cast.ts';
import { Discovery, type DiscoveryOptions } from './discovery.ts';
import { Player } from './player.ts';
import { RokuTransport } from './roku.ts';
import type { PlayMeta, Speaker, Transport } from './types.ts';
import { UpnpTransport } from './upnp.ts';

export function transportFor(device: Speaker): Transport {
  switch (device.kind) {
    case 'cast': return new CastTransport(device);
    case 'bridge': return new BridgeTransport(device);
    case 'upnp': return new UpnpTransport(device);
    case 'roku': return new RokuTransport(device);
    case 'airplay': return new AirPlayTransport(device);
    case 'bluos': return new BluOSTransport(device);
  }
}

/** A Cast device with a screen, going by what it calls itself. */
const SCREEN = /\b(tv|chromecast(?! audio)|shield|bravia)\b/i;
const IDLE_EVERY = 5000;
const UNLINK_EVERY = 60_000;

/** "Kitchen + Dining; Bedroom + Bathroom": the groups, each a list of speaker names. */
export function parseGroups(text: string): string[][] {
  return text.split(/[;\n]/).map((g) => g.split('+').map((n) => n.trim().toLowerCase()).filter(Boolean)).filter((g) => g.length > 1);
}

export interface SpeakersOptions extends DiscoveryOptions {
  /** The server's address as speakers reach it; empty: the one the server works out. */
  address: string;
  /** Speaker groups, as the admin wrote them. */
  groups: string;
  /** Groups of BluOS speakers that were not made here are taken apart. */
  unlinkOtherGroups: boolean;
}

export class Speakers implements OutputDriver {
  readonly discovery: Discovery;
  readonly players = new Map<string, Player>();
  private readonly server: OutputsHost;
  private readonly options: SpeakersOptions;
  private readonly groups: string[][];
  /** Every speaker seen since the start, also those discovery has lost for now. */
  private readonly known = new Map<string, Speaker>();
  private timers: NodeJS.Timeout[] = [];
  private idleBusy = false;

  constructor(server: OutputsHost, options: SpeakersOptions) {
    this.server = server;
    this.options = options;
    this.groups = parseGroups(options.groups);
    this.discovery = new Discovery(options, (list) => this.changed(list));
  }

  start() {
    this.discovery.start();
    const every = (ms: number, fn: () => Promise<void>) => {
      const t = setInterval(() => void fn().catch(() => {}), ms);
      t.unref();
      this.timers.push(t);
    };
    every(IDLE_EVERY, () => this.readIdle());
    if (this.options.unlinkOtherGroups) every(UNLINK_EVERY, () => this.unlinkOtherGroups());
    return this;
  }

  // --- the list ---------------------------------------------------------------

  private changed(list: Speaker[]) {
    for (const d of list) this.known.set(d.id, d);
    const ids = new Set(list.map((d) => d.id));
    for (const p of this.players.values()) p.speakersChanged(ids);
    this.server.announce(list.map((d) => this.output(d)));
    void this.readIdle().catch(() => {});
  }
  private output(d: Speaker): Output {
    const others = this.groupOf(d).found.map((m) => m.name);
    return {
      id: d.id,
      name: d.name,
      kind: d.kind === 'roku' || (d.kind === 'cast' && SCREEN.test(`${d.model} ${d.name}`)) ? 'tv' : 'speaker',
      model: others.length ? `${d.model}, with ${others.join(' and ')}` : d.model,
    };
  }
  /** The speakers a speaker plays together with, by the admin's groups. Only BluOS speakers can play in time with each other. */
  private groupOf(d: Speaker): { ids: Set<string>; found: Speaker[] } {
    const names = d.kind === 'bluos' ? this.groups.find((g) => g.includes(d.name.trim().toLowerCase())) : undefined;
    if (!names) return { ids: new Set(), found: [] };
    const inGroup = (s: Speaker) => s.id !== d.id && s.kind === 'bluos' && names.includes(s.name.trim().toLowerCase());
    return { ids: new Set([...this.known.values()].filter(inGroup).map((s) => s.id)), found: this.discovery.list().filter(inGroup) };
  }

  // --- what the server asks ------------------------------------------------------

  private speaker(id: string) {
    const d = this.discovery.get(id);
    if (!d) throw new Error('That speaker is not on the network any more');
    return d;
  }
  private base() {
    const base = (this.options.address || this.server.address || '').replace(/\/+$/, '');
    if (!base) throw new Error('Slopify does not know its own address on the home network: fill it in in the Speakers plugin\'s settings');
    return base;
  }
  private player(d: Speaker): Player {
    let p = this.players.get(d.id);
    // Found anew at another address since: a player for where it is now.
    if (p && (p.speaker.host !== d.host || p.speaker.port !== d.port) && !p.transport) p = undefined;
    if (p) return p;
    p = new Player(d, {
      transport: transportFor,
      report: (state) => this.server.report(d.id, state),
      log: this.options.log,
      group: () => this.groupOf(d),
      busy: (m) => this.busy(m, d.id),
      take: async (m) => { await this.players.get(m.id)?.stop(); },
    });
    this.players.set(d.id, p);
    return p;
  }
  /** Whether a speaker plays something a group should not take it from. */
  private async busy(m: Speaker, forId: string) {
    if (this.players.get(m.id)?.playing) return true;
    for (const [id, p] of this.players) if (id !== forId && p.has(m.id) && p.playing) return true;
    try {
      const st = await new BluOSTransport(m).status();
      return st.state === 'play' || st.state === 'stream';
    } catch {
      return false;
    }
  }

  async play(id: string, song: OutputSong, positionMs: number) {
    const d = this.speaker(id);
    const base = this.base();
    const meta: PlayMeta = {
      duration: song.durationMs / 1000, title: song.title, artist: song.artist, album: song.album, contentType: song.mime,
      artwork: song.art ? `${base}${song.art}` : undefined,
    };
    // Picked by itself, a speaker that was playing along in another's group leaves it.
    for (const p of this.players.values()) if (p.speaker.id !== id) await p.dropMember(id);
    await this.player(d).play(`${base}${song.stream}`, meta, positionMs / 1000);
  }
  async pause(id: string) {
    await this.players.get(id)?.pause();
  }
  async resume(id: string) {
    const p = this.players.get(id);
    if (!p) throw new Error('That speaker has nothing to carry on with');
    await p.resume();
  }
  async seek(id: string, positionMs: number) {
    await this.players.get(id)?.seek(positionMs / 1000);
  }
  async stop(id: string) {
    await this.players.get(id)?.stop();
  }
  async setVolume(id: string, level: number) {
    const p = this.players.get(id);
    if (p?.transport) return p.setVolume(level);
    // Not playing for us: only a BluOS speaker is set from here. Reaching a
    // Cast device just for this would start its receiver app, which can turn a TV on.
    const d = this.speaker(id);
    if (d.kind !== 'bluos') throw new Error(`${d.name} takes a volume only while it plays`);
    await new BluOSTransport(d).setVolume(level);
  }
  async close() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.discovery.stop();
    await Promise.all([...this.players.values()].map((p) => p.shutdown().catch(() => {})));
    this.players.clear();
  }

  // --- BluOS speakers by themselves -------------------------------------------------

  /** The volume of the BluOS speakers nothing of ours plays on, so it can be shown and set before the music starts. */
  async readIdle() {
    if (this.idleBusy) return;
    this.idleBusy = true;
    try {
      for (const d of this.discovery.list()) {
        if (d.kind !== 'bluos' || this.players.get(d.id)?.transport) continue;
        const st = await new BluOSTransport(d).status().catch(() => null);
        if (st) this.server.report(d.id, { playing: false, positionMs: 0, volume: st.volume });
      }
    } finally {
      this.idleBusy = false;
    }
  }
  /** Followers a BluOS speaker has that were not linked here (in its own app, by another controller) are let go. */
  async unlinkOtherGroups() {
    const byHost = new Map(this.discovery.list().filter((d) => d.kind === 'bluos').map((d) => [d.host, d]));
    for (const d of byHost.values()) {
      try {
        const t = new BluOSTransport(d);
        const ours = this.players.get(d.id);
        for (const sl of (await t.sync()).slaves) {
          const follower = byHost.get(sl.host);
          if (follower && ours?.has(follower.id)) continue;
          await t.removeSlave(sl.host, sl.port);
          this.options.log(`groups: unlinked ${follower?.name ?? sl.host} from ${d.name} (not a group made here)`);
        }
      } catch {
        // Out of reach now; the next round.
      }
    }
  }
}
