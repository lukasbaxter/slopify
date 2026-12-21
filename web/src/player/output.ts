// Makes the sound, when the session says this device is the one playing.
// One <audio> element plays the current song; the song after it is fetched
// ahead so the change is quick. The session says what and where; this
// reports back what is really happening, and moves on by itself at the end
// of a song (the session hands out the songs coming up for exactly that).
import { address, routes } from '../api/client.ts';
import { createStore } from '../lib/store.ts';
import { type QueueEntry, type SessionState, isOutput, mediaTicket, positionNow, report, session } from '../state/session.ts';

const audio = new Audio();
audio.preload = 'auto';
const ahead = new Audio();
ahead.preload = 'auto';

/** What this device itself is doing, for the seek bar and the buttons. */
export const local = createStore<{ entryId: string | null; buffering: boolean; error: string | null }>({ entryId: null, buffering: false, error: null });
export const volume = createStore<number>(Number(localStorage.getItem('slopify.volume') ?? '1'));
audio.volume = volume.get();
volume.subscribe(() => {
  audio.volume = volume.get();
  try { localStorage.setItem('slopify.volume', String(volume.get())); } catch { /* not kept */ }
});

let loaded: QueueEntry | null = null;
let actedOn = -1; // the session's controlSeq we have obeyed
let wantPlaying = false;

/** Where the sound is, in ms: this device's own position when it is playing, else the session's. */
export const currentPosition = (): number => (isOutput() && loaded ? audio.currentTime * 1000 : positionNow());

async function streamUrl(entry: QueueEntry, mp3 = false): Promise<string> {
  const t = await mediaTicket();
  return `${address(mp3 ? routes.streamMp3 : routes.streamOriginal, { params: { id: entry.track.id } })}?t=${encodeURIComponent(t)}`;
}

async function load(entry: QueueEntry, positionMs: number, play: boolean) {
  loaded = entry;
  wantPlaying = play;
  local.set({ entryId: entry.id, buffering: true, error: null });
  const url = await streamUrl(entry);
  if (loaded !== entry) return;
  audio.src = url;
  if (positionMs > 500) audio.currentTime = positionMs / 1000;
  if (play) await audio.play().catch(playRefused);
  tell();
}

/** The browser would not start sound (no click on this page yet): say paused, so the button offers Play. */
function playRefused(err: unknown) {
  if ((err as DOMException)?.name === 'NotAllowedError') {
    wantPlaying = false;
    tell();
  }
}

function stop() {
  loaded = null;
  wantPlaying = false;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  local.set({ entryId: null, buffering: false, error: null });
}

const tell = () => {
  if (isOutput()) report({ entryId: loaded?.id ?? null, positionMs: audio.currentTime * 1000, playing: !audio.paused && !audio.ended });
};

/** Brings the sound into line with the session. */
function follow(s: SessionState | null) {
  if (!s || !isOutput(s) || !s.current) {
    if (loaded) stop();
    actedOn = s?.controlSeq ?? -1;
    return;
  }
  const commanded = s.controlSeq !== actedOn;
  actedOn = s.controlSeq;
  if (loaded?.id !== s.current.id) {
    // Our own move to the next song is reported before the session says it; only a command or a first load changes the song under us.
    if (commanded || !loaded) void load(s.current, positionNow(s), s.playing);
  } else if (commanded) {
    const target = positionNow(s);
    if (Math.abs(audio.currentTime * 1000 - target) > 1500) audio.currentTime = target / 1000;
    wantPlaying = s.playing;
    if (s.playing && audio.paused) void audio.play().catch(playRefused);
    if (!s.playing && !audio.paused) audio.pause();
  }
  // Fetch the start of the next song ahead of time.
  const next = s.upNext[0];
  if (next && ahead.dataset.entry !== next.id) {
    ahead.dataset.entry = next.id;
    void streamUrl(next).then((url) => { if (ahead.dataset.entry === next.id) ahead.src = url; });
  }
}

/** The end of a song: on to the next one by ourselves, and say so. */
function ended() {
  const s = session.get();
  if (!s || !loaded) return;
  if (s.repeat === 'one') {
    audio.currentTime = 0;
    void audio.play().catch(playRefused);
    return tell();
  }
  const next = s.upNext[0];
  if (!next) {
    stop();
    return report({ entryId: null, positionMs: 0, playing: false });
  }
  void load(next, 0, true);
}

audio.addEventListener('ended', ended);
audio.addEventListener('playing', () => { local.set((l) => ({ ...l, buffering: false })); tell(); });
audio.addEventListener('pause', () => { if (!audio.ended) tell(); });
audio.addEventListener('waiting', () => local.set((l) => ({ ...l, buffering: true })));
audio.addEventListener('seeked', tell);
audio.addEventListener('error', () => {
  // A file the browser cannot play as it is: ask for it as MP3, once.
  const entry = loaded;
  if (!entry || audio.src.includes('/mp3?')) return local.set((l) => ({ ...l, buffering: false, error: audio.error?.message || 'error' }));
  const at = audio.currentTime;
  void streamUrl(entry, true).then((url) => {
    if (loaded !== entry) return;
    audio.src = url;
    if (at > 0.5) audio.currentTime = at;
    if (wantPlaying) void audio.play().catch(playRefused);
  });
});
setInterval(() => { if (loaded && !audio.paused) tell(); }, 5000);

/** Starts following the session. Called once the account is signed in. */
export function startOutput() {
  follow(session.get());
  return session.subscribe(() => follow(session.get()));
}

/** Moves this device's own sound at once, when it is the one playing. The session is told with intents.seek. */
export function seekTo(positionMs: number) {
  if (isOutput() && loaded) audio.currentTime = positionMs / 1000;
}

// iPhone / iPad: the element plays straight to the speaker, never through Web
// Audio. Locked, a track change left the element playing (clock running) into
// a graph iOS had stopped: silence, the lock screen showing paused, and play
// doing nothing.
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export interface AudioTap { context: AudioContext; source: AudioNode }
let tap: AudioTap | null = null;
/**
 * This device's sound as a Web Audio node, for things that draw it (the
 * visualizer). Made the first time it is asked for, from then on the sound
 * runs through it to the speakers. Null where that cannot be done.
 */
export function audioTap(): AudioTap | null {
  if (!tap) {
    if (IS_IOS || typeof AudioContext === 'undefined') return null;
    // 'playback' latency = a comfortable buffer, no glitching. A
    // MediaElementSource follows the element across src changes.
    const context = new AudioContext({ latencyHint: 'playback' });
    const source = context.createMediaElementSource(audio);
    source.connect(context.destination);
    // The context is resumed on every play (a suspended context is silent).
    audio.addEventListener('play', () => void context.resume().catch(() => {}));
    tap = { context, source };
  }
  void tap.context.resume().catch(() => {});
  return tap;
}
