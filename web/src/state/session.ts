// The play session. The server owns it: what is playing, the queue, which
// device makes the sound. This keeps the latest copy, keeps a live
// connection open for changes, and sends what the listener wants.
// Nothing here makes sound; player/output.ts does, when this device is the
// one the session names.
import type { ClientMessage, ConnectedDevice, DeviceInfo, ServerMessage, Session } from '@slopify/contract';
import { API_PREFIX } from '@slopify/contract';
import type { z } from 'zod';
import { type Answer, call, deviceId, routes, wasOwnChange, whenChanged } from '../api/client.ts';
import { createStore } from '../lib/store.ts';
import { deviceName } from './auth.ts';

export type SessionState = z.infer<typeof Session>;
export type QueueEntry = SessionState['upNext'][number];
export type Device = z.infer<typeof ConnectedDevice>;
type Incoming = z.infer<typeof ServerMessage>;
type Outgoing = z.infer<typeof ClientMessage>;

export const session = createStore<SessionState | null>(null);
export const devices = createStore<Device[]>([]);
/** Whether the live connection is open. */
export const connected = createStore(false);
/** Our clock minus the server's, in ms. */
let clockOffset = 0;
export const serverNow = () => Date.now() - clockOffset;

export const thisDevice: z.infer<typeof DeviceInfo> = { id: deviceId, name: deviceName(), kind: 'web', canPlay: true };
export const isOutput = (s: SessionState | null = session.get()) => s?.device?.id === deviceId;

/** Takes a session if it is not older than the one we have. */
export function accept(next: SessionState) {
  const have = session.get();
  if (have && next.rev < have.rev) return;
  clockOffset = Date.now() - next.serverTime;
  session.set(next);
}

/** Where the current song is right now, in ms, going by the session. */
export function positionNow(s: SessionState | null = session.get()): number {
  if (!s?.current) return 0;
  const pos = s.playing ? s.positionMs + (serverNow() - s.at) : s.positionMs;
  return Math.max(0, Math.min(pos, s.current.track.durationMs));
}

// --- the live connection ---------------------------------------------------

const topics = new Map<string, Set<() => void>>();
/** Calls back when something else of the account's changes ("likes", "playlists", ...), here or on another device. */
export function onChange(topic: string, fn: () => void): () => void {
  if (!topics.has(topic)) topics.set(topic, new Set());
  topics.get(topic)!.add(fn);
  return () => topics.get(topic)?.delete(fn);
}

const tell = (topic: string) => { for (const fn of [...(topics.get(topic) ?? [])]) fn(); };
// This page's own changes, as soon as the call went through.
whenChanged(tell);

let socket: WebSocket | null = null;
let wanted = false;
let retryMs = 1000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pingTimer: ReturnType<typeof setInterval> | undefined;

export async function connect() {
  wanted = true;
  if (socket) return;
  let ticket: string;
  try {
    ticket = (await mediaTicket());
  } catch {
    return again();
  }
  if (!wanted || socket) return;
  const ws = new WebSocket(`${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${API_PREFIX}/session/socket?t=${encodeURIComponent(ticket)}`);
  socket = ws;
  const openedAt = Date.now();
  ws.onopen = () => {
    send({ type: 'hello', device: thisDevice });
    connected.set(true);
    pingTimer = setInterval(() => send({ type: 'ping' }), 25_000);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as Incoming;
    if (m.type === 'session') accept(m.session);
    else if (m.type === 'devices') devices.set(m.devices);
    else if (m.type === 'change') { if (!wasOwnChange(m.changeId)) tell(m.topic); }
    else if (m.type === 'pong') clockOffset = Date.now() - m.serverTime;
  };
  ws.onclose = () => {
    if (socket === ws) socket = null;
    clearInterval(pingTimer);
    connected.set(false);
    // Only a connection that lived earns a quick retry.
    if (Date.now() - openedAt > 10_000) retryMs = 1000;
    if (wanted) again();
  };
}
function again() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void connect(), retryMs);
  retryMs = Math.min(retryMs * 2, 30_000);
}
export function disconnect() {
  wanted = false;
  clearTimeout(retryTimer);
  socket?.close();
  socket = null;
  session.set(null);
  devices.set([]);
  ticketKept = null;
}
function send(m: Outgoing): boolean {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(m));
  return true;
}

/** From the device making the sound: what it is on, and where. */
export function report(r: { entryId: string | null; positionMs: number; playing: boolean }) {
  const controlSeq = session.get()?.controlSeq;
  const state = { ...r, positionMs: Math.max(0, Math.round(r.positionMs)), ...(controlSeq !== undefined ? { controlSeq } : {}) };
  if (!send({ type: 'state', ...state })) void call(routes.reportPlayback, { body: { device: thisDevice, ...state } }).then(accept, () => {});
}

// --- media tickets ----------------------------------------------------------

let ticketKept: { ticket: string; expiresAt: number } | null = null;
/** A ticket for stream addresses (audio elements cannot send the sign-in header). Good for a day; renewed well before. */
export async function mediaTicket(): Promise<string> {
  if (ticketKept && ticketKept.expiresAt - Date.now() > 3_600_000) return ticketKept.ticket;
  ticketKept = await call(routes.streamTicket);
  return ticketKept.ticket;
}

// --- what the listener wants ------------------------------------------------

type PlayBody = Parameters<typeof call<typeof routes.play>>[1]['body'];
const took = (s: SessionState) => { accept(s); return s; };

export const intents = {
  play: (body: PlayBody) => call(routes.play, { body }).then(took),
  pause: () => call(routes.pause).then(took),
  resume: () => call(routes.resume).then(took),
  toggle: () => (session.get()?.playing ? intents.pause() : intents.resume()),
  next: () => call(routes.next).then(took),
  previous: () => call(routes.previous).then(took),
  seek: (positionMs: number) => call(routes.seek, { body: { positionMs: Math.round(positionMs) } }).then(took),
  repeat: (repeat: SessionState['repeat']) => call(routes.setRepeat, { body: { repeat } }).then(took),
  shuffle: (shuffle: SessionState['shuffle']) => call(routes.setShuffle, { body: { shuffle } }).then(took),
  transfer: (id: string, play?: boolean) => call(routes.transfer, { body: { deviceId: id, ...(play === undefined ? {} : { play }) } }).then(took),
  sleep: (sleep: SessionState['sleep']) => call(routes.setSleep, { body: { sleep } }).then(took),
  /** The volume of a network speaker. */
  deviceVolume: (id: string, level: number) => call(routes.setDeviceVolume, { params: { id }, body: { level } }).then((list) => devices.set(list)),
  queueAdd: (trackIds: string[], where: 'next' | 'end'): Promise<Answer<typeof routes.queueAdd>> =>
    call(routes.queueAdd, { body: { trackIds, where } }).then((r) => { accept(r.session); return r; }),
  queueRemove: (entryIds: string[]) => call(routes.queueRemove, { body: { entryIds } }).then(took),
  queueClear: () => call(routes.queueClear).then(took),
  queueMove: (entryId: string, toIndex: number | 'next') => call(routes.queueMove, { params: { entryId }, body: { to: toIndex } }).then(took),
  queuePlay: (entryId: string) => call(routes.queuePlay, { params: { entryId } }).then(took),
};

export async function loadSession() {
  accept(await call(routes.session));
}
