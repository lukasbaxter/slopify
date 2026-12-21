// A silent copy of what the session is playing, for the visualizer on a device
// the sound is not coming out of: the MP3 encode is fetched as bytes, cut at
// frame boundaries, decoded and scheduled on the AudioContext clock into a
// node that is never connected to the speakers. No media element is involved
// (one captured by Web Audio can still be heard on iOS); a buffer source with
// no path to the destination cannot make a sound.
//
// Time-keeping: every MP3 frame is a fixed number of samples, so a chunk's
// place in the song is `base + framesBefore * samplesPerFrame / sampleRate`,
// exact whatever the decoder trims at chunk edges. A frame lost at a boundary
// is a 26 ms hole, never drift that adds up.

const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** The Layer III frame that starts at `i`, or null. */
function frameAt(b: Uint8Array, i: number): { len: number; sr: number; spf: number } | null {
  if (i + 4 > b.length || b[i] !== 0xFF || (b[i + 1]! & 0xE0) !== 0xE0) return null;
  const ver = (b[i + 1]! >> 3) & 3, layer = (b[i + 1]! >> 1) & 3;
  if (ver === 1 || layer !== 1) return null;
  const bi = b[i + 2]! >> 4, si = (b[i + 2]! >> 2) & 3, pad = (b[i + 2]! >> 1) & 1;
  if (bi === 0 || bi === 15 || si === 3) return null;
  const kbps = (ver === 3 ? BR1 : BR2)[bi]!, sr = SR[ver]![si]!;
  const spf = ver === 3 ? 1152 : 576;
  return { len: Math.floor((spf / 8) * kbps * 1000 / sr) + pad, sr, spf };
}

const CHUNK_SECONDS = 2;
const AHEAD_SECONDS = 8; // stop pulling the encode when this much is scheduled

let shared: AudioContext | null = null;
/**
 * The context the silent copy runs in. A browser only lets a context run once
 * the page has been clicked: call this from the click that shows the visualizer.
 */
export function shadowContext(): AudioContext | null {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!shared || shared.state === 'closed') {
    // Nothing of it reaches a speaker, so it renders to no output device where
    // the browser can do that; others ignore the option or throw.
    try { shared = new Ctx({ sinkId: { type: 'none' } } as AudioContextOptions); } catch { shared = new Ctx(); }
  }
  void shared.resume().catch(() => {});
  return shared;
}

export class Shadow {
  /** What draws listens here; nothing is downstream of it. */
  readonly source: GainNode;
  /** The song of the stream now loaded. */
  id: string | null = null;
  /** Seconds ahead of the playhead to ask for, learned from how late the first sound was. */
  lead = 1;
  loading = false;
  paused = true;
  retried = false;
  loadedAt = 0;
  onPlaying: (() => void) | null = null;
  private base = 0;
  private run = 0;
  private abort: AbortController | null = null;
  private t0 = 0;
  private nodes = new Set<AudioBufferSourceNode>();

  readonly ctx: AudioContext;

  constructor(ctx: AudioContext) { this.ctx = ctx; this.source = ctx.createGain(); }

  /** The second of the song coming out of `source` right now. */
  get position(): number {
    return this.paused || this.loading ? this.base : this.base + (this.ctx.currentTime - this.t0);
  }

  stop() {
    this.run++;
    this.abort?.abort(); this.abort = null;
    for (const n of this.nodes) { try { n.stop(); } catch { /* not started */ } }
    this.nodes.clear();
    this.paused = true; this.loading = false;
  }

  /**
   * Starts a fresh stream that begins at second `base` of the song. `want` says where the
   * sound is right now: a stream that is ready early waits until the sound gets to `base`.
   */
  load(url: string, base: number, want?: () => number) {
    this.stop();
    const run = this.run, ctx = this.ctx;
    const ac = new AbortController(); this.abort = ac;
    this.base = base; this.loading = true; this.paused = false;
    void (async () => {
      const res = await fetch(url, { signal: ac.signal });
      if (!res.ok || !res.body) throw new Error(`shadow ${res.status}`);
      const reader = res.body.getReader();
      let buf: Uint8Array = new Uint8Array(0), frames = 0, first = true, chunkEnd = 0;
      const emit = async (bytes: Uint8Array, nFrames: number, sr: number, spf: number) => {
        const at = frames * spf / sr; // where in the stream this chunk is
        frames += nFrames;
        const sound = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
        if (run !== this.run) return;
        if (first) { first = false; this.t0 = ctx.currentTime + Math.max(0.05, want ? base - want() : 0); this.loading = false; this.onPlaying?.(); }
        const when = this.t0 + at;
        if (when + sound.duration < ctx.currentTime) return; // decoded too late
        const node = ctx.createBufferSource(); node.buffer = sound; node.connect(this.source);
        node.onended = () => { this.nodes.delete(node); try { node.disconnect(); } catch { /* gone */ } };
        this.nodes.add(node);
        const late = Math.max(0, ctx.currentTime - when);
        node.start(Math.max(when, ctx.currentTime), late);
        chunkEnd = when + sound.duration;
      };
      for (;;) {
        // Never decode more than AHEAD_SECONDS ahead of the clock.
        while (run === this.run && chunkEnd - ctx.currentTime > AHEAD_SECONDS) await new Promise((r) => setTimeout(r, 250));
        if (run !== this.run) return;
        const { done, value } = await reader.read();
        if (run !== this.run) return;
        if (value) { const nb = new Uint8Array(buf.length + value.length); nb.set(buf); nb.set(value, buf.length); buf = nb; }
        // Cut whole frames off the front, CHUNK_SECONDS at a time.
        let i = 0, start = -1, n = 0, sr = 0, spf = 0;
        const flush = async (end: number) => { if (n) await emit(buf.subarray(start, end), n, sr, spf); start = -1; n = 0; };
        while (i + 4 <= buf.length) {
          const f = frameAt(buf, i);
          if (!f) { if (start >= 0) await flush(i); i++; continue; } // tag or mid-frame: find the next one
          if (i + f.len > buf.length && !done) break; // half a frame: wait for the rest
          if (start < 0) { start = i; sr = f.sr; spf = f.spf; }
          n++; i += Math.min(f.len, buf.length - i);
          if (n * spf / sr >= CHUNK_SECONDS) await flush(i);
          if (run !== this.run) return;
        }
        if (done) { await flush(Math.min(i, buf.length)); return; }
        buf = buf.subarray(start >= 0 ? start : i);
      }
    })().catch((e: unknown) => {
      if ((e as Error)?.name !== 'AbortError' && run === this.run) { console.warn('shadow stream', e); this.loading = false; }
    });
  }

  close() { this.stop(); try { this.source.disconnect(); } catch { /* not connected */ } }
}
