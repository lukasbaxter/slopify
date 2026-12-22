// Bluesound / BluOS players: the plain HTTP API on :11000 (undocumented but
// stable, no sign-in). The player pulls the stream. BluOS players can be
// linked to play in time with each other (its "sync"); that is what the
// groups of this plugin use.
import http from 'node:http';
import { coded, sleep, type PlayMeta, type Speaker, type Status, type Transport } from './types.ts';

export const BLUOS_PORT = 11000;

function request(host: string, port: number, path: string, timeoutMs = 6000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path, timeout: timeoutMs, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { body += c; });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve(body);
        else reject(new Error(`BluOS ${path} -> HTTP ${res.statusCode}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error(`BluOS ${path} timed out`)));
    req.on('error', reject);
  });
}
const HUNG_UP = /hang up|ECONNRESET|EPIPE|socket/i;
// Only reads are tried again: BluOS hangs up DURING a seek, and a second
// /Play?seek= lands mid-change and kills the stream.
const RETRYABLE = /^\/(Status|SyncStatus)\b/;
async function requestRetry(host: string, port: number, path: string) {
  try {
    return await request(host, port, path);
  } catch (err) {
    if (!HUNG_UP.test((err as Error).message) || !RETRYABLE.test(path)) throw err;
    await sleep(400);
    return request(host, port, path);
  }
}
function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  if (!m) return null;
  return m[1]!.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
const level100 = (level: number) => Math.max(0, Math.min(100, Math.round(level)));

export interface Unit { host: string; port: number }

export class BluOSTransport implements Transport {
  private readonly device: Speaker;
  private metaSafe: { ok: boolean; probed: boolean; at: number } | null = null;
  private lastVolume: number | undefined;
  private wasPlaying = false;
  private ownVol: { at: number; level: number | null; muted: boolean } | null = null;

  constructor(device: Speaker) {
    this.device = device;
  }
  private get(path: string) {
    return requestRetry(this.device.host, this.device.port, path);
  }

  // Seeking before the stream is open tears it down (playing, the position frozen at 0, silence).
  async waitUntilSeekable(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const s = await this.status().catch(() => null);
      if (s && s.canSeek && (s.playing || s.position > 0)) return true;
      await sleep(300);
    }
    return false;
  }
  // Firmware before 4.16 makes the stream unseekable when song details ride
  // along with the address. A probe that answered is final; one that failed
  // (a dropped /SyncStatus) is tried again after 10 minutes, not held
  // against the speaker for good.
  private async metadataIsSafe() {
    if (this.metaSafe && (this.metaSafe.probed || Date.now() - this.metaSafe.at < 10 * 60 * 1000)) return this.metaSafe.ok;
    try {
      const xml = await this.get('/SyncStatus');
      const versions = [...xml.matchAll(/version="([0-9]+(?:\.[0-9]+)+)"/g)].map((m) => m[1]!);
      const bluos = versions.find((v) => v.split('.').length >= 3) ?? versions[0];
      const [maj = 0, min = 0] = (bluos ?? '0.0').split('.').map(Number);
      this.metaSafe = { ok: !!bluos && (maj > 4 || (maj === 4 && min >= 16)), probed: true, at: Date.now() };
    } catch {
      this.metaSafe = { ok: false, probed: false, at: Date.now() };
    }
    return this.metaSafe.ok;
  }
  // BluOS cannot open a stream part-way in: play from the start muted, seek, unmute.
  async play(url: string, meta: PlayMeta = {}, startAt = 0) {
    const q = new URLSearchParams({ url });
    if (await this.metadataIsSafe()) {
      if (meta.title) q.set('title1', meta.title);
      if (meta.artist) q.set('title2', meta.artist);
      if (meta.album) q.set('title3', meta.album);
      if (meta.artwork) q.set('image', meta.artwork);
    }
    const target = Math.max(0, Math.round(startAt || 0));
    this.wasPlaying = true;
    if (target < 2) return this.get(`/Play?${q.toString()}`);
    let muted = false;
    try {
      await this.get('/Volume?mute=1');
      muted = true;
      const res = await this.get(`/Play?${q.toString()}`);
      await this.seek(target).catch(() => {});
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const s = await this.status().catch(() => null);
        if (s && s.position >= target - 1) break;
        await sleep(150);
      }
      return res;
    } finally {
      if (muted) await this.get('/Volume?mute=0').catch(() => {});
    }
  }
  resume() {
    return this.get('/Play');
  }
  pause() {
    return this.get('/Pause');
  }
  async stop() {
    this.wasPlaying = false;
    await this.get('/Pause').catch(() => {});
    const res = await this.get('/Stop');
    await this.get('/Clear').catch(() => {});
    return res;
  }
  setVolume(level: number) {
    this.ownVol = null;
    return this.get(`/Volume?level=${level100(level)}`);
  }
  // This speaker's own level, even while it leads a group: tell_slaves=0 so
  // a leader does not pass the change on (the group's balance is set per
  // speaker), and /Volume reads the speaker's own, not the group's.
  setOwnVolume(level: number) {
    this.ownVol = null;
    return this.get(`/Volume?level=${level100(level)}&tell_slaves=0`);
  }
  async ownVolume(): Promise<number | null> {
    const v = Number(tag(await this.get('/Volume'), 'volume'));
    return Number.isFinite(v) && v >= 0 ? v : null;
  }
  // In a group, every member's /Status carries the group's volume (0 while
  // the leader sits at 0), not the speaker's own: shown as its own, it
  // snapped the slider to 0 after every change. /Volume is the speaker's
  // own; it is read at most once a second (status() runs four times a second).
  private async volumeOf(statusXml: string): Promise<{ level: number | null; muted: boolean }> {
    const num = (v: string | null) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    if (!/<groupName>/i.test(statusXml)) return { level: num(tag(statusXml, 'volume')), muted: tag(statusXml, 'mute') === '1' };
    if (this.ownVol && Date.now() - this.ownVol.at < 1000) return this.ownVol;
    try {
      const xml = await this.get('/Volume');
      this.ownVol = { at: Date.now(), level: num(tag(xml, 'volume')), muted: /\smute="1"/.test(xml) };
    } catch {
      this.ownVol = { at: Date.now(), level: null, muted: false };
    }
    return this.ownVol;
  }
  async seek(seconds: number) {
    if (!(await this.waitUntilSeekable())) throw coded('BluOS stream is not seekable yet', 'ENOSEEK');
    const target = Math.max(0, Math.round(seconds));
    await this.get(`/Play?seek=${target}`).catch((err: Error) => {
      if (!HUNG_UP.test(err.message)) throw err;
    });
    for (let i = 0; i < 5; i += 1) {
      await sleep(500);
      const after = await this.status().catch(() => null);
      if (!after) continue;
      if (Math.abs(after.position - target) <= 12 || after.position > target) return after;
    }
    throw coded(`BluOS ignored seek (asked ${target}s)`, 'ESEEKDRIFT');
  }
  async status(): Promise<Status> {
    const xml = await this.get('/Status');
    const state = tag(xml, 'state');
    const { level: rawVol, muted } = await this.volumeOf(xml);
    if (!muted && rawVol != null && rawVol >= 0) this.lastVolume = rawVol;
    const playing = state === 'play' || state === 'stream';
    const position = Number(tag(xml, 'secs') ?? 0);
    const duration = Number(tag(xml, 'totlen') ?? 0);
    // The stream ran out: stopped by itself near the end of what it was playing.
    const ended = this.wasPlaying && state === 'stop' && duration > 0 && position >= duration - 3;
    return {
      playing, state, title: tag(xml, 'title1'), artist: tag(xml, 'title2'), album: tag(xml, 'title3'),
      volume: muted ? (this.lastVolume ?? rawVol) : rawVol != null && rawVol >= 0 ? rawVol : null, muted,
      position, duration, canSeek: tag(xml, 'canSeek') === '1', streamUrl: tag(xml, 'streamUrl'), ended, coarse: true,
      service: tag(xml, 'service'), serviceName: tag(xml, 'serviceName'), inputId: tag(xml, 'inputId'), image: tag(xml, 'image'),
    };
  }
  close() {}

  // --- BluOS sync (groups) -----------------------------------------------------
  /** Who this unit follows, and who follows it. */
  async sync(): Promise<{ master: Unit | null; slaves: Unit[] }> {
    const xml = await this.get('/SyncStatus');
    const m = /<master(?:\s+port="(\d+)")?[^>]*>([^<]+)<\/master>/i.exec(xml);
    const slaves = [...xml.matchAll(/<slave\s+id="([^"]+)"\s+port="(\d+)"/gi)].map((x) => ({ host: x[1]!, port: Number(x[2]) }));
    return { master: m ? { host: m[2]!.trim(), port: Number(m[1] || BLUOS_PORT) } : null, slaves };
  }
  addSlave(host: string, port: number) {
    return this.get(`/AddSlave?${new URLSearchParams({ slave: host, port: String(port) })}`);
  }
  removeSlave(host: string, port: number) {
    return this.get(`/RemoveSlave?${new URLSearchParams({ slave: host, port: String(port) })}`);
  }
  // Out of any group it is a member of, and rid of its own followers, except
  // the ones in `keep` ("host:port"): a leader forming its group anew keeps
  // the members it already has (dropping them all left them unlinked and silent).
  async standAlone(keep: Set<string> = new Set()) {
    const st = await this.sync();
    if (st.master) await new BluOSTransport({ ...this.device, host: st.master.host, port: st.master.port }).removeSlave(this.device.host, this.device.port);
    for (const sl of st.slaves) if (!keep.has(`${sl.host}:${sl.port}`)) await this.removeSlave(sl.host, sl.port);
  }
}

// ---- slopify-speaker/1 ------------------------------------------------------
// Slopify's own small protocol, for a speaker someone builds themselves (a
// microcontroller in front of an amplifier or a Bluetooth soundbar). All of
// it, plain GETs with JSON answers on :7780 (no sign-in, home network only):
//   /info                  {api:"slopify-speaker/1", id, name, model, formats:["mp3"], maxKbps}
//   /play?url=&startAt=s   fetch that http:// address and play it, starting the stream at s seconds
//                          (the device adds startAt to the address; the server's MP3 route honours it)
//   /pause  /resume  /stop
//   /volume?level=0-100
//   /status                {state: playing|buffering|paused|idle|stream, position, volume, ended,
//                           source, url, error}
// State "stream" means something else pushed audio to it (source names it,
// e.g. Spotify): that reads as the speaker taken by another app. The device
// decodes nothing but MP3, at a bitrate it names, so every song is handed
// over as the server's MP3; a seek is a new /play.
export const BRIDGE_PORT = 7780;

export class BridgeTransport implements Transport {
  private readonly device: Speaker;
  private info: { maxKbps: number } | null = null;
  private last: string | null = null;
  private failures = 0;

  constructor(device: Speaker) {
    this.device = device;
  }
  private async get(path: string, timeoutMs = 6000): Promise<Record<string, unknown>> {
    const body = await request(this.device.host, this.device.port, path, timeoutMs);
    return body ? (JSON.parse(body) as Record<string, unknown>) : {};
  }
  private async kbps() {
    if (!this.info) this.info = { maxKbps: Number((await this.get('/info')).maxKbps) || 160 };
    return this.info.maxKbps;
  }
  // .../stream/<id>?t=... -> .../stream/<id>/mp3?t=...&bitrate=...
  private mp3Url(url: string, kbps: number) {
    const u = new URL(url);
    if (!/\/mp3$/.test(u.pathname)) u.pathname = `${u.pathname.replace(/\/+$/, '')}/mp3`;
    u.searchParams.set('bitrate', String(kbps * 1000));
    u.searchParams.delete('startAt');
    return u.toString();
  }
  // No song details: the device has no screen.
  async play(url: string, _meta: PlayMeta = {}, startAt = 0) {
    if (!/^http:/i.test(url)) throw new Error(`${this.device.name} can only fetch http:// streams: fill in the server's plain address on the home network in the Speakers plugin's settings`);
    this.last = this.mp3Url(url, await this.kbps());
    return this.get(`/play?${new URLSearchParams({ url: this.last, startAt: String(Math.max(0, startAt)) })}`, 15000);
  }
  resume() {
    return this.get('/resume', 15000);
  }
  pause() {
    return this.get('/pause');
  }
  stop() {
    return this.get('/stop').catch(() => null);
  }
  async seek(seconds: number) {
    if (!this.last) return null;
    return this.get(`/play?${new URLSearchParams({ url: this.last, startAt: String(Math.max(0, seconds)) })}`, 15000);
  }
  setVolume(level: number) {
    return this.get(`/volume?level=${level100(level)}`);
  }
  async status(): Promise<Status> {
    let s: Record<string, unknown>;
    try {
      s = await this.get('/status', 4000);
      this.failures = 0;
    } catch (e) {
      // One missed poll is WiFi; a few in a row is a device that went away.
      if (++this.failures >= 3) return { playing: false, state: 'IDLE', position: 0, duration: 0, volume: null, gone: true };
      throw e;
    }
    const state = String(s.state || 'idle');
    const theirs = state === 'stream';
    const source = typeof s.source === 'string' && s.source ? s.source : null;
    return {
      playing: state === 'playing' || state === 'buffering' || theirs,
      state: theirs ? 'stream' : state === 'paused' ? 'PAUSED' : state === 'idle' ? 'IDLE' : state === 'buffering' ? 'BUFFERING' : 'PLAYING',
      position: Number(s.position) || 0, duration: 0,
      volume: typeof s.volume === 'number' ? s.volume : null,
      ended: !!s.ended,
      service: theirs ? (source ?? 'stream') : 'url',
      serviceName: theirs ? (source ?? 'another app') : null,
      // A speaker counts as taken only by a stream address that is not ours;
      // a source pushed with no address (Bluetooth, a line in) still names
      // one, the way a Roku names the app in front.
      streamUrl: typeof s.url === 'string' && s.url ? s.url : theirs ? `bridge-source:${source ?? 'stream'}` : null,
      canSeek: true,
    };
  }
  close() {}
}
