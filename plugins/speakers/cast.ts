// Google Cast (Chromecast, Google TV, Nest and other Cast speakers, and the
// speaker groups made in Google Home): the Default Media Receiver over
// CASTV2, which needs no registered app. The receiver pulls the stream.
import { createRequire } from 'node:module';
import { coded, type PlayMeta, type Speaker, type Status, type Transport } from './types.ts';

// castv2-client has no types of its own; what is used of it is spelled out here.
type Callback<T = unknown> = (err: Error | null, result?: T) => void;
interface MediaStatus {
  playerState?: string; idleReason?: string; currentTime?: number; mediaSessionId?: number;
  media?: { duration?: number; contentId?: string; metadata?: { title?: string; artist?: string; albumName?: string } };
}
interface Emitter {
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  removeListener(event: string, listener: (...args: any[]) => void): unknown;
}
export interface CastPlayer extends Emitter {
  load(media: object, options: object, cb: Callback<MediaStatus>): void;
  getStatus(cb: Callback<MediaStatus>): void;
  play(cb: Callback): void;
  pause(cb: Callback): void;
  stop(cb: Callback): void;
  seek(seconds: number, cb: Callback): void;
}
export interface CastClient extends Emitter {
  connect(options: string | { host: string; port?: number }, cb: () => void): void;
  launch(app: unknown, cb: Callback<CastPlayer>): void;
  getStatus(cb: Callback<{ volume?: { level?: number; muted?: boolean } }>): void;
  setVolume(volume: { level: number }, cb: Callback): void;
  stop(player: CastPlayer, cb: Callback): void;
  close(): void;
}

const castv2 = createRequire(import.meta.url)('castv2-client') as { Client: new () => CastClient; DefaultMediaReceiver: unknown };
/** What is used to reach a receiver. Tests put a pretend one here. */
export const castDeps: { Client: new () => CastClient; DefaultMediaReceiver: unknown } = { Client: castv2.Client, DefaultMediaReceiver: castv2.DefaultMediaReceiver };

// castv2-client has no time limits of its own: a request to a receiver that
// went away is never answered, and one status read that hung froze the
// speaker's player (its poll and every later command). Every call is bounded.
export const CAST_TIMEOUT_MS = 8000;
function bounded<T>(p: Promise<T>, what: string, ms = CAST_TIMEOUT_MS): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, reject) => { t = setTimeout(() => reject(coded(`Cast ${what} timed out`, 'ECASTTIMEOUT')), ms); })]).finally(() => clearTimeout(t));
}
const asked = <T>(run: (cb: Callback<T>) => void) => new Promise<T>((resolve, reject) => run((err, result) => (err ? reject(err) : resolve(result as T))));
const codeOf = (err: unknown) => (err as { code?: string } | null)?.code;

type Command = 'play' | 'pause' | 'stop' | 'getStatus';

export class CastTransport implements Transport {
  private readonly device: Speaker;
  private client: CastClient | null = null;
  private player: CastPlayer | null = null;
  private loading: Promise<unknown> | null = null;
  private lastState: string | null = null;
  // The connection died under us (socket error, the receiver closed it):
  // that must read as "gone", never as the song having ended.
  private gone = false;

  constructor(device: Speaker) {
    this.device = device;
  }

  private async connect(): Promise<CastPlayer> {
    if (this.player) return this.player;
    const client = new castDeps.Client();
    this.client = client;
    this.gone = false;
    await bounded(new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => { client.removeListener('error', onError); reject(err); };
      client.once('error', onError);
      // A Cast group answers on a port of its own.
      client.connect({ host: this.device.host, port: this.device.port || 8009 }, () => { client.removeListener('error', onError); resolve(); });
    }), 'connect').catch((e) => { this.close(); throw e; });
    client.on('error', () => { this.gone = true; this.close(); });
    client.on('close', () => { this.player = null; this.gone = true; });
    const player = await bounded(asked<CastPlayer>((cb) => client.launch(castDeps.DefaultMediaReceiver, cb)), 'launch').catch((e) => { this.close(); throw e; });
    // The receiver app closed (its idle timeout, or another app cast to the
    // device): this media session is over. Without this the player object
    // stayed and every request went to a session that no longer exists.
    player.on('close', () => { if (this.player === player) { this.player = null; this.gone = true; } });
    this.player = player;
    return player;
  }

  async play(url: string, meta: PlayMeta = {}, startAt = 0) {
    // One load at a time: two overlapping LOADs make two media sessions and the kept id goes stale.
    if (this.loading) await this.loading.catch(() => {});
    this.loading = this.doPlay(url, meta, startAt);
    try {
      return await this.loading;
    } finally {
      this.loading = null;
    }
  }
  private async doPlay(url: string, meta: PlayMeta, startAt: number) {
    const player = await this.connect();
    const media = {
      contentId: url, contentType: meta.contentType || 'audio/mpeg', streamType: 'BUFFERED',
      metadata: { type: 0, metadataType: 3, title: meta.title || 'Unknown title', artist: meta.artist || '', albumName: meta.album || '', images: meta.artwork ? [{ url: meta.artwork }] : [] },
    };
    const opts: { autoplay: boolean; currentTime?: number } = { autoplay: true };
    if (startAt > 0) opts.currentTime = Math.max(0, Math.floor(startAt));
    // A receiver that cannot play (TV off, stream out of reach) still takes the load, then flips to IDLE/ERROR.
    // Listening starts before the LOAD and the load's own answer counts too: a receiver that is already
    // PLAYING when it answers sends no later status, and waiting on one cost every quick skip the
    // full 6 s (eight presses of "back" took a minute to play out).
    const isSettled = (s: MediaStatus | null | undefined) => !!s && (s.playerState === 'PLAYING' || s.playerState === 'BUFFERING' || (s.playerState === 'IDLE' && s.idleReason === 'ERROR'));
    let onStatus: (s: MediaStatus) => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = new Promise<MediaStatus | null>((resolve) => {
      onStatus = (s) => { if (isSettled(s)) resolve(s); };
      player.on('status', onStatus);
      timer = setTimeout(() => resolve(null), 6000);
    });
    let status: MediaStatus;
    let settled: MediaStatus | null;
    try {
      status = await bounded(asked<MediaStatus>((cb) => player.load(media, opts, cb)), 'load');
      settled = isSettled(status) ? status : await heard;
    } finally {
      player.removeListener('status', onStatus);
      clearTimeout(timer);
    }
    if (settled && settled.playerState === 'IDLE' && settled.idleReason === 'ERROR') throw coded(`${this.device.name} could not play this. If it drives a TV, check the TV is on.`, 'ECASTLOAD');
    await bounded(asked<MediaStatus>((cb) => player.getStatus(cb)), 'status').catch(() => {}); // the media session's id, afresh
    this.lastState = 'PLAYING';
    return settled ?? status;
  }
  private async withPlayer(method: Command | 'seek', seconds = 0): Promise<MediaStatus | null> {
    const player = await this.connect();
    const run = () => bounded(asked<MediaStatus>((cb) => (method === 'seek' ? player.seek(seconds, cb as Callback) : player[method](cb as Callback))), method);
    try {
      return await run();
    } catch (err) {
      if (codeOf(err) === 'ECASTTIMEOUT') { this.lost(); throw err; }
      if (!/INVALID_MEDIA_SESSION_ID/.test((err as Error)?.message ?? '')) throw err;
      const s = await bounded(asked<MediaStatus>((cb) => player.getStatus(cb)), 'status').catch(() => null);
      if (!s || !s.mediaSessionId) return null;
      return run();
    }
  }
  // A receiver that stopped answering: the connection counts as gone, so the
  // session is let go of instead of waited on.
  private lost() {
    this.gone = true;
    this.close();
  }
  resume() {
    return this.withPlayer('play');
  }
  pause() {
    return this.withPlayer('pause');
  }
  seek(seconds: number) {
    return this.withPlayer('seek', Math.max(0, Math.round(seconds)));
  }
  async stop() {
    // Nothing of ours is on the device (never connected, or the session is
    // gone): there is nothing to stop. Connecting only to stop launched the
    // receiver app again, which can turn a TV on and end whatever is on it now.
    if (!this.player || this.gone) { this.close(); return null; }
    const player = this.player;
    try {
      return await this.withPlayer('stop');
    } catch {
      const client = this.client;
      try { if (client) await bounded(asked((cb) => client.stop(player, cb)), 'stop'); } catch { /* it is closed below */ }
      this.close();
      return null;
    }
  }
  async setVolume(level: number) {
    await this.connect();
    const client = this.client!;
    return bounded(asked((cb) => client.setVolume({ level: Math.max(0, Math.min(1, level / 100)) }, cb)), 'volume');
  }
  private async receiverVolume(): Promise<{ level: number | null; muted: boolean }> {
    const client = this.client;
    if (!client) return { level: null, muted: false };
    const st = await bounded(asked<{ volume?: { level?: number; muted?: boolean } }>((cb) => client.getStatus(cb)), 'receiver status').catch(() => null);
    return { level: typeof st?.volume?.level === 'number' ? Math.round(st.volume.level * 100) : null, muted: !!st?.volume?.muted };
  }
  async status(): Promise<Status> {
    if (!this.player) {
      const v = await this.receiverVolume();
      return { playing: false, state: 'IDLE', position: 0, duration: 0, volume: v.level, muted: v.muted, gone: this.gone };
    }
    let s: MediaStatus | null;
    try {
      s = await this.withPlayer('getStatus');
    } catch (e) {
      if (codeOf(e) === 'ECASTTIMEOUT' || this.gone) return { playing: false, state: 'IDLE', position: 0, duration: 0, volume: null, gone: true };
      throw e;
    }
    const v = await this.receiverVolume();
    if (!s) return { playing: false, state: 'IDLE', position: 0, duration: 0, volume: v.level, muted: v.muted, ended: !this.gone && this.lastState === 'PLAYING', gone: this.gone };
    const md = s.media?.metadata ?? {};
    const ended = s.playerState === 'IDLE' && s.idleReason === 'FINISHED';
    this.lastState = s.playerState ?? null;
    return {
      playing: s.playerState === 'PLAYING', state: s.playerState ?? null, title: md.title ?? null, artist: md.artist ?? null, album: md.albumName ?? null,
      position: s.currentTime ?? 0, duration: s.media?.duration ?? 0, volume: v.level, muted: v.muted, streamUrl: s.media?.contentId ?? null, ended, canSeek: true,
    };
  }
  close() {
    this.player = null;
    const client = this.client;
    this.client = null;
    if (client) { try { client.close(); } catch { /* gone */ } }
  }
}
