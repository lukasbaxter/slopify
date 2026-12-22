// What the parts of this plugin say to each other: a speaker as discovery
// found it, and a transport, which is one way of driving a speaker.

export type SpeakerKind = 'cast' | 'bluos' | 'bridge' | 'upnp' | 'airplay' | 'roku';

export interface Speaker {
  id: string;
  kind: SpeakerKind;
  name: string;
  model: string;
  host: string;
  port: number;
  /** Found by trying addresses, not by an announcement. */
  swept?: boolean;
  /** Found by SSDP: searches it misses count against it. */
  ssdp?: boolean;
  /** Named by the admin: it stays listed whatever discovery says. */
  manual?: boolean;
  /** DLNA control addresses (kind 'upnp'). */
  avTransport?: string;
  renderingControl?: string | null;
  connectionManager?: string | null;
  sonos?: boolean;
  /** AirPlay services and their TXT records (kind 'airplay'). */
  raop?: { port: number; name: string; txt: Record<string, string> } | null;
  airplay?: { port: number; host: string; txt: Record<string, string> } | null;
}

/** A song as a transport gets it. Times are in seconds, as speakers count. */
export interface PlayMeta {
  duration?: number;
  title?: string;
  artist?: string;
  album?: string;
  artwork?: string | undefined;
  contentType?: string;
}

export interface Status {
  playing: boolean;
  state: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  position: number;
  duration: number;
  volume: number | null;
  muted?: boolean;
  streamUrl?: string | null;
  /** The stream ran out by itself. */
  ended?: boolean;
  /** The speaker is not there any more. */
  gone?: boolean;
  canSeek?: boolean;
  /** It counts in whole seconds. */
  coarse?: boolean;
  service?: string | null;
  serviceName?: string | null;
  inputId?: string | null;
  image?: string | null;
}

/**
 * One way of driving a speaker. All but AirPlay pull the stream themselves,
 * so the address handed to `play` must be one the speaker can reach: the
 * server's address on the home network, never localhost.
 */
export interface Transport {
  play(url: string, meta?: PlayMeta, startAt?: number): Promise<unknown>;
  resume(): Promise<unknown>;
  pause(): Promise<unknown>;
  stop(): Promise<unknown>;
  seek(seconds: number): Promise<unknown>;
  setVolume(level: number): Promise<unknown>;
  status(): Promise<Status>;
  close(): void;
}

/** A stream address is ours when it has this in it; anything else on a speaker is someone else's music. */
export const OURS = '/api/v1/stream/';

export const HTTP_ONLY = (name: string) =>
  `${name} can only fetch http:// streams: fill in the server's plain address on the home network in the Speakers plugin's settings`;

/** The server's MP3 of a song made as it is sent (every speaker plays it): `.../stream/<id>?t=` becomes `.../stream/<id>/track.mp3?t=&bitrate=`. */
export function mp3Url(url: string, startAt = 0, bitrate = 320_000, name = 'track.mp3') {
  const u = new URL(url);
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${name}`;
  u.searchParams.set('bitrate', String(bitrate));
  if (startAt > 0) u.searchParams.set('startAt', String(Math.floor(startAt)));
  else u.searchParams.delete('startAt');
  return u.toString();
}

/** An error with a code to tell it by. */
export const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
