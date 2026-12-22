// Finding the speakers on the home network:
//   _googlecast._tcp       -> Chromecast / Google TV / Cast speakers (CASTV2 on :8009)
//   _musc._tcp             -> Bluesound / BluOS players (plain HTTP on :11000)
//   _slopify-speaker._tcp  -> anything speaking the small "slopify-speaker/1" HTTP API on :7780
//   _raop._tcp / _airplay._tcp -> AirPlay receivers: Apple TV, HomePod, AirPlay speakers
//   SSDP MediaRenderer     -> DLNA renderers: Sonos, HEOS, smart TVs, Kodi...
//   SSDP roku:ecp          -> Roku players and TVs
// A box that speaks several of these is listed once, by the best of them
// (BluOS, then Cast, then DLNA, then AirPlay, then Roku): a Denon receiver
// answers HEOS/DLNA and AirPlay, a Sonos DLNA and AirPlay, a Google TV Cast
// and DLNA.
// mDNS is not enough on its own: Google TV devices in particular go missing
// from the multicast browse (a wired one never showed up while it answered
// on :8009 the whole time), so every minute the server's own /24 is also
// tried for the known ports, and anything that answers is asked for its
// name over plain HTTP. Where neither reaches (another network segment, a
// container without host networking), the admin names addresses.
import net from 'node:net';
import os from 'node:os';
import { Bonjour, type Browser } from 'bonjour-service';
import { airplayConfig } from './airplay.ts';
import { BLUOS_PORT, BRIDGE_PORT } from './bluos.ts';
import { getText, isHomeAddress } from './net.ts';
import { parseRokuInfo, ROKU_PORT } from './roku.ts';
import { parseDescription, RENDERER, ROKU_ST, search, SONOS_ZP, type SsdpHit } from './ssdp.ts';
import type { Speaker, SpeakerKind } from './types.ts';

export const KINDS: SpeakerKind[] = ['bluos', 'bridge', 'cast', 'upnp', 'airplay', 'roku'];
// One entry per box: lower wins.
const RANK: Record<SpeakerKind, number> = { bluos: 0, bridge: 1, cast: 2, upnp: 3, airplay: 4, roku: 5 };
const CAST_PORT = 8009;
const SONOS_PORT = 1400;
const SWEEP_EVERY = 60 * 1000;
const HOME = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

// "Denon" + "Denon AVR-X1700H" is "Denon AVR-X1700H"; a long credits line
// for a manufacturer ("Ivo Clarysse, Henner Zeller") is left out.
function upnpModel(manufacturer: string, model: string) {
  const m = model.trim();
  const maker = manufacturer.trim().replace(/,? (inc|corp|corporation|ltd|gmbh|co)\.?$/i, '');
  if (!maker || maker.length > 24 || /,/.test(maker) || m.toLowerCase().startsWith(maker.toLowerCase().split(' ')[0]!)) return (m || maker || 'DLNA').slice(0, 64);
  return `${maker} ${m}`.trim().slice(0, 64);
}

/** The network interfaces that are a home network: not a VPN's, not a container bridge's, not link-local. */
function homeInterfaces(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (/^(br-|docker|veth|virbr|wg|tailscale|tun|tap)/.test(name)) continue;
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address)) continue;
      if (HOME.test(a.address)) out.push(a.address);
    }
  }
  return out;
}
/** The server's own address on the home network; mDNS and SSDP are kept to it so multicast does not wander into a tunnel. */
export const lanAddress = (): string | undefined => homeInterfaces()[0];

/** What mDNS says of a service, as far as it is used here. */
export interface Announced { name: string; fqdn?: string; host?: string; port?: number; addresses?: string[]; txt?: Record<string, unknown> }

export interface DiscoveryOptions {
  /** The protocols to look for. */
  kinds: Set<SpeakerKind>;
  /** Listen for announcements and search (mDNS, SSDP). */
  announcements: boolean;
  /** Try every address of the server's own network for the known ports. */
  sweep: boolean;
  /** Addresses the admin named: "host", "host:port", or the address of a DLNA description. */
  manual: string[];
  log: (m: string) => void;
}

export class Discovery {
  readonly devices = new Map<string, Speaker>();
  private readonly options: DiscoveryOptions;
  private readonly onChange: (list: Speaker[]) => void;
  private bonjour: Bonjour | null = null;
  private browsers: Browser[] = [];
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;
  private missed = new Map<string, number>();
  private sweeping = false;
  private airplaySeen = new Map<string, { raop?: Announced; airplay?: Announced }>();
  /** Descriptions read, by LOCATION. */
  private described = new Map<string, { at: number; dev: Speaker | null }>();
  private ssdpMissed = new Map<string, number>();
  private ssdpBusy = false;
  private manualMissed = new Map<string, number>();
  /** Replaced in tests, which have no network. */
  search = search;
  getText = getText;

  constructor(options: DiscoveryOptions, onChange: (list: Speaker[]) => void) {
    this.options = options;
    this.onChange = onChange;
  }

  private wants(kind: SpeakerKind) {
    return this.options.kinds.has(kind);
  }

  start() {
    if (this.running) return;
    this.running = true;
    if (this.options.announcements) this.browse();
    this.timer = setInterval(() => void this.look(), SWEEP_EVERY);
    this.timer.unref();
    this.first = setTimeout(() => void this.look(), 1500);
    this.first.unref();
  }
  private browse() {
    const iface = lanAddress();
    // Bound to every address, joined on the home network's interface: a
    // socket bound to the interface's own address (multicast-dns's default
    // when given one) never receives multicast on Linux, so browsing bound
    // that way heard no announcements at all.
    try {
      this.bonjour = new Bonjour((iface ? { interface: iface, bind: '0.0.0.0', reuseAddr: true } : undefined) as ConstructorParameters<typeof Bonjour>[0]);
    } catch (e) {
      this.options.log(`mdns: ${(e as Error).message}`);
      return;
    }
    const b = this.bonjour;
    const watch = (type: string, kind: SpeakerKind) => {
      if (!this.wants(kind)) return;
      const browser = b.find({ type }, (s) => this.announced(type, s as unknown as Announced));
      browser.on('down', (s) => this.left(type, s as unknown as Announced));
      this.browsers.push(browser);
    };
    watch('googlecast', 'cast');
    watch('musc', 'bluos');
    watch('slopify-speaker', 'bridge');
    watch('raop', 'airplay');
    watch('airplay', 'airplay');
  }
  /** One round of looking: a search, the named addresses, the sweep. */
  async look() {
    await Promise.all([
      this.options.announcements ? this.ssdpSweep().catch(() => {}) : null,
      this.manualSweep().catch(() => {}),
      this.sweep().catch(() => {}),
    ]);
  }
  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
    for (const b of this.browsers) { try { b.stop(); } catch { /* already taken down */ } }
    this.browsers = [];
    if (this.bonjour) { try { this.bonjour.destroy(); } catch { /* already taken down */ } }
    this.bonjour = null;
  }

  // Every box once, by the best way to drive it: an entry is hidden when a
  // better kind on the same address has the same name (a Denon is "Denon
  // AVR-X1700H" over HEOS/DLNA and over AirPlay). Two different players on
  // one machine (Kodi with AirPlay, a Linux box with a DLNA renderer and
  // shairport-sync) have their own names and both stay.
  list(): Speaker[] {
    const all = [...this.devices.values()].filter((d) => this.wants(d.kind));
    const norm = (n: string) => n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const same = (a: string, b: string) => {
      const x = norm(a);
      const y = norm(b);
      return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
    };
    return all
      .filter((d) => !all.some((o) => o !== d && o.host === d.host && RANK[o.kind] < RANK[d.kind] && same(o.name, d.name)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  get(id: string) {
    return this.devices.get(id) ?? null;
  }

  private add(dev: Speaker | null) {
    if (!dev || !dev.host) return;
    const before = JSON.stringify(this.devices.get(dev.id));
    this.devices.set(dev.id, dev);
    if (before !== JSON.stringify(dev)) this.onChange(this.list());
  }

  // ---- mDNS -------------------------------------------------------------------
  // Only an address on a home network: an announcement is not signed, and a
  // song's address (with the account's ticket) goes to this host.
  private address(service: Announced): string {
    return (service.addresses ?? []).find(isHomeAddress) ?? '';
  }
  /** A service was announced. */
  announced(type: string, service: Announced) {
    const host = this.address(service);
    const txt = service.txt ?? {};
    if (type === 'googlecast') {
      this.add({ id: `cast:${String(txt.id || service.fqdn || service.name)}`, kind: 'cast', name: String(txt.fn || service.name), model: String(txt.md || 'Google Cast'), host, port: service.port || CAST_PORT });
    } else if (type === 'musc') {
      this.add({ id: `bluos:${host}`, kind: 'bluos', name: service.name, model: 'BluOS', host, port: BLUOS_PORT });
    } else if (type === 'slopify-speaker') {
      if (host) this.identifyBridge(host, service.port || BRIDGE_PORT).then((d) => this.add(d && { ...d, swept: false })).catch(() => {});
    } else if (type === 'raop' || type === 'airplay') this.addAirPlay(service, type);
  }
  /** A service said goodbye. */
  left(type: string, service: Announced) {
    const host = this.address(service);
    const airplay = type === 'raop' || type === 'airplay';
    if (airplay) this.airplaySeen.delete(host);
    let changed = false;
    for (const [id, d] of this.devices) {
      if (d.host !== host || d.manual) continue;
      if (airplay ? d.kind === 'airplay' : !d.swept && !d.ssdp && d.kind !== 'airplay') {
        this.devices.delete(id);
        changed = true;
      }
    }
    if (changed) this.onChange(this.list());
  }
  // _raop._tcp is "AABBCCDDEEFF@Kitchen" with the stream TXT (et, cn, md, pk...);
  // _airplay._tcp is "Kitchen" with features / deviceid / model. Both are
  // merged into one speaker per address.
  private addAirPlay(service: Announced, which: 'raop' | 'airplay') {
    const host = this.address(service);
    if (!airplayConfig.binary) return; // nothing to stream with
    if (!host) return;
    const entry = this.airplaySeen.get(host) ?? {};
    entry[which] = service;
    this.airplaySeen.set(host, entry);
    const txt = (s: Announced): Record<string, string> => Object.fromEntries(Object.entries(s.txt ?? {}).map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString('utf8') : String(v)]));
    const r = entry.raop;
    const a = entry.airplay;
    const rt = r ? txt(r) : null;
    const at = a ? txt(a) : null;
    const mac = (at?.deviceid || (r ? r.name.split('@')[0] : '') || host).replace(/[^0-9a-f]/gi, '').toLowerCase();
    const name = a ? a.name : r!.name.split('@').slice(1).join('@') || r!.name;
    this.add({
      id: `airplay:${mac}`, kind: 'airplay', name: name.slice(0, 64), model: at?.model || rt?.am || 'AirPlay', host, port: a?.port || r?.port || 7000,
      raop: r ? { port: r.port ?? 7000, name: r.name, txt: rt! } : null,
      airplay: a ? { port: a.port ?? 7000, host: String(a.host || host), txt: at! } : null,
    });
  }

  // ---- SSDP: DLNA renderers and Rokus -------------------------------------------
  async ssdpSweep() {
    const targets = [...(this.wants('upnp') ? [RENDERER, SONOS_ZP] : []), ...(this.wants('roku') ? [ROKU_ST] : [])];
    if (this.ssdpBusy || !targets.length) return;
    this.ssdpBusy = true;
    try {
      const hits = await this.search(targets, lanAddress());
      const byLocation = new Map<string, SsdpHit>();
      for (const h of hits) if (HOME.test(h.host) && !byLocation.has(h.location)) byLocation.set(h.location, h);
      const seen = new Set<string>();
      let changed = false;
      await Promise.all([...byLocation.values()].map(async (h) => {
        const dev = await this.describe(h).catch(() => null);
        if (!dev) return;
        seen.add(dev.id);
        const before = JSON.stringify(this.devices.get(dev.id));
        if (this.devices.get(dev.id)?.manual) return;
        this.devices.set(dev.id, dev);
        if (before !== JSON.stringify(dev)) changed = true;
      }));
      // UDP answers go missing: three searches in a row without it.
      for (const [id, d] of this.devices) {
        if (!d.ssdp) continue;
        if (seen.has(id)) { this.ssdpMissed.delete(id); continue; }
        const n = (this.ssdpMissed.get(id) ?? 0) + 1;
        this.ssdpMissed.set(id, n);
        if (n >= 3) {
          this.devices.delete(id);
          this.ssdpMissed.delete(id);
          changed = true;
        }
      }
      if (changed) this.onChange(this.list());
    } finally {
      this.ssdpBusy = false;
    }
  }
  private async describe(h: SsdpHit): Promise<Speaker | null> {
    const cached = this.described.get(h.location);
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.dev;
    const loc = new URL(h.location);
    if (loc.hostname !== h.host) return null; // a description elsewhere than the answer came from
    const dev = /roku:ecp/i.test(h.st)
      ? await this.identifyRoku(h.host, Number(loc.port) || ROKU_PORT)
      : await this.identifyRenderer(h.location);
    if (dev) dev.ssdp = true;
    this.described.set(h.location, { at: Date.now(), dev });
    return dev;
  }

  // ---- asking a known address who it is -------------------------------------------
  async identifyRenderer(location: string): Promise<Speaker | null> {
    const d = parseDescription(await this.getText(location, 3000), location);
    if (!d) return null;
    const loc = new URL(location);
    return {
      id: `upnp:${d.udn.toLowerCase()}`, kind: 'upnp', name: d.name, model: d.sonos ? `Sonos ${d.model}`.replace(/^Sonos Sonos/, 'Sonos') : upnpModel(d.manufacturer, d.model),
      host: loc.hostname, port: Number(loc.port) || 80, avTransport: d.avTransport, renderingControl: d.renderingControl, connectionManager: d.connectionManager, sonos: d.sonos,
    };
  }
  async identifyRoku(host: string, port = ROKU_PORT): Promise<Speaker | null> {
    const info = parseRokuInfo(await this.getText(`http://${host}:${port}/query/device-info`));
    return info && { id: `roku:${info.udn.toLowerCase()}`, kind: 'roku', name: info.name, model: info.model, host, port };
  }
  /** A Cast device says its name on its setup port, :8008. */
  async identifyCast(host: string, port = 8008): Promise<Speaker | null> {
    const info = JSON.parse(await this.getText(`http://${host}:${port}/setup/eureka_info?params=name,device_info&options=detail`)) as { name?: string; ssdp_udn?: string; device_info?: { ssdp_udn?: string; model_name?: string } };
    const udn = String(info.ssdp_udn || info.device_info?.ssdp_udn || '').replace(/-/g, '');
    if (!info.name) return null;
    return { id: `cast:${udn || host}`, kind: 'cast', name: info.name, model: info.device_info?.model_name || 'Google Cast', host, port: CAST_PORT, swept: true };
  }
  async identifyBluOS(host: string, port = BLUOS_PORT): Promise<Speaker | null> {
    const xml = await this.getText(`http://${host}:${port}/SyncStatus`);
    const name = (/\sname="([^"]*)"/.exec(xml) ?? [])[1];
    if (!name) return null;
    return { id: `bluos:${host}${port === BLUOS_PORT ? '' : `:${port}`}`, kind: 'bluos', name: name.replace(/&amp;/g, '&'), model: 'BluOS', host, port, swept: true };
  }
  /** A "slopify-speaker/1" device says who it is at /info. */
  async identifyBridge(host: string, port = BRIDGE_PORT): Promise<Speaker | null> {
    const info = JSON.parse(await this.getText(`http://${host}:${port}/info`)) as { api?: string; id?: string; name?: string; model?: string };
    if (!/^slopify-speaker\//.test(String(info.api ?? '')) || !info.name) return null;
    return { id: `bridge:${String(info.id || host).toLowerCase()}`, kind: 'bridge', name: String(info.name), model: String(info.model || 'Speaker'), host, port, swept: true };
  }

  // ---- addresses the admin named ----------------------------------------------------
  /** Who is at a named address: each protocol that is on is asked in turn, on the port given or on its usual one. */
  async identifyNamed(address: string): Promise<Speaker | null> {
    if (/^https?:\/\//i.test(address)) return this.wants('upnp') ? this.identifyRenderer(address) : null;
    const m = /^(\[[^\]]+\]|[^:\s]+)(?::(\d+))?$/.exec(address);
    if (!m) return null;
    const host = m[1]!;
    const port = m[2] ? Number(m[2]) : undefined;
    const tries: [SpeakerKind, () => Promise<Speaker | null>][] = [
      ['bluos', () => this.identifyBluOS(host, port)],
      ['bridge', () => this.identifyBridge(host, port)],
      ['cast', () => this.identifyCast(host, port === CAST_PORT ? undefined : port)],
      ['upnp', () => this.identifyRenderer(`http://${host}:${port ?? SONOS_PORT}/xml/device_description.xml`)],
      ['roku', () => this.identifyRoku(host, port)],
    ];
    for (const [kind, ask] of tries) {
      if (!this.wants(kind)) continue;
      const dev = await ask().catch(() => null);
      if (dev) return dev;
    }
    return null;
  }
  async manualSweep() {
    let changed = false;
    const found = new Set<string>();
    for (const address of this.options.manual) {
      const dev = await this.identifyNamed(address).catch(() => null);
      if (!dev) continue;
      delete dev.swept;
      dev.manual = true;
      found.add(dev.id);
      this.manualMissed.delete(dev.id);
      const before = JSON.stringify(this.devices.get(dev.id));
      this.devices.set(dev.id, dev);
      if (before !== JSON.stringify(dev)) changed = true;
    }
    // Two rounds in a row without an answer: gone, until it answers again.
    for (const [id, d] of this.devices) {
      if (!d.manual || found.has(id)) continue;
      const n = (this.manualMissed.get(id) ?? 0) + 1;
      this.manualMissed.set(id, n);
      if (n >= 2) {
        this.devices.delete(id);
        this.manualMissed.delete(id);
        changed = true;
      }
    }
    if (changed) this.onChange(this.list());
  }

  // ---- trying the addresses of the server's own network ------------------------------
  // Only real home-network interfaces: with host networking every Docker
  // bridge (and the VPNs) shows up too, and trying 20-odd of them took over
  // a minute after each start, during which nobody could see a speaker.
  subnets(): string[] {
    return [...new Set(homeInterfaces().map((a) => a.split('.').slice(0, 3).join('.')))];
  }
  open(host: string, port: number, ms = 800): Promise<boolean> {
    return new Promise((resolve) => {
      const sock = net.connect({ host, port });
      const done = (ok: boolean) => {
        try { sock.destroy(); } catch { /* closed */ }
        resolve(ok);
      };
      sock.setTimeout(ms, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    });
  }
  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const ports = [...(this.wants('cast') ? [CAST_PORT] : []), ...(this.wants('bluos') ? [BLUOS_PORT] : []), ...(this.wants('bridge') ? [BRIDGE_PORT] : [])];
      const queue: [string, number][] = [];
      if (this.options.sweep) for (const net24 of this.subnets()) for (let i = 1; i < 255; i++) for (const p of ports) queue.push([`${net24}.${i}`, p]);
      const known = new Map([...this.devices.values()].map((d) => [`${d.host}:${d.port}`, d]));
      const seen = new Set<string>();
      let changed = false;
      // What mDNS found is asked too, on its own port (a Cast group's, an
      // AirPlay receiver's), wherever it is: it ages out below like the rest.
      const queued = new Set(queue.map(([h, p]) => `${h}:${p}`));
      for (const d of this.devices.values()) {
        const key = `${d.host}:${d.port}`;
        if (d.ssdp || d.manual || queued.has(key)) continue;
        queued.add(key);
        queue.push([d.host, d.port]);
      }
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const [host, port] = next;
          if (!(await this.open(host, port))) continue;
          seen.add(`${host}:${port}`);
          if (known.has(`${host}:${port}`)) continue;
          try {
            const dev = port === CAST_PORT ? await this.identifyCast(host) : port === BLUOS_PORT ? await this.identifyBluOS(host) : await this.identifyBridge(host, port);
            if (dev && !this.devices.has(dev.id)) {
              this.devices.set(dev.id, dev);
              changed = true;
            }
          } catch {
            // It answers on the port but is not one of ours.
          }
        }
      };
      await Promise.all(Array.from({ length: 64 }, worker));
      // Two rounds in a row without an answer: gone. Found by mDNS too: one
      // switched off without a goodbye stayed listed for ever.
      for (const [id, d] of this.devices) {
        if (d.ssdp || d.manual) continue;
        const key = `${d.host}:${d.port}`;
        if (seen.has(key)) { this.missed.delete(key); continue; }
        const n = (this.missed.get(key) ?? 0) + 1;
        this.missed.set(key, n);
        if (n >= 2) {
          this.devices.delete(id);
          this.missed.delete(key);
          if (d.kind === 'airplay') this.airplaySeen.delete(d.host);
          changed = true;
        }
      }
      if (changed) this.onChange(this.list());
    } finally {
      this.sweeping = false;
    }
  }
}
