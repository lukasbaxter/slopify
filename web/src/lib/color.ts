// Colours: the fixed palettes of the mix tiles, the tint of a page's header,
// and the colours picked out of a cover picture.
export type Rgb = [r: number, g: number, b: number];

// Spotify's Daily Mix tiles: artist photo up top, a solid colour band with the
// label at the bottom. One palette entry per mix, rotating.
export const MIX_COLORS = ['#e8115b', '#1e3264', '#8d67ab', '#e13300', '#148a08', '#0d73ec', '#7d4b32', '#ba5d07'];
// Your Top Songs has a scheme of its own: bright, starting cyan then yellow.
export const TOP_COLORS = ['#22d3ee', '#fde047', '#f472b6', '#a3e635', '#fb923c', '#a78bfa', '#34d399', '#f87171'];

function hexRgb(hex: string | null | undefined): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}

/** The label colour that reads on a band of this colour: dark on the bright ones. */
export function inkOn(hex: string | null | undefined): string {
  const rgb = hexRgb(hex);
  if (!rgb) return '#fff';
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]) > 0.28 ? '#121212' : '#fff';
}

/** A radio's or mix's colour: the same for a seed on every device. */
export function radioColor(seedId: string): string {
  let n = 0;
  for (let i = 0; i < seedId.length; i++) n += seedId.charCodeAt(i);
  return MIX_COLORS[n % MIX_COLORS.length]!;
}

// Average colour straight out of a blurhash (its DC term is the mean sRGB of
// the image), so a header tints itself without fetching or decoding the cover.
const B83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
export function blurhashAverage(hash: string | null | undefined): Rgb | null {
  if (!hash || hash.length < 6) return null;
  let v = 0;
  for (const c of hash.slice(2, 6)) { const i = B83.indexOf(c); if (i < 0) return null; v = v * 83 + i; }
  return [v >> 16 & 255, v >> 8 & 255, v & 255];
}

function rgbToHsl(r: number, g: number, b: number): [h: number, s: number, l: number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const f = (n: number) => { const k = (n + h * 12) % 12; const a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}

/** Spotify darkens/saturates the extracted colour so white text stays legible. */
export function heroTint(rgb: Rgb | null | undefined, phone = false): string | null {
  if (!rgb) return null;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  let sat = s;
  if (phone) {
    // Spotify iOS headers are deep and muted (navy, dark green):
    // clamp S <= 65% / L <= 38% and blend 45% toward the page colour.
    sat = Math.min(.65, sat > .04 ? Math.max(sat, .3) : sat);
    const L = Math.min(.38, Math.max(.24, l));
    return `color-mix(in srgb, hsl(${Math.round(h * 360)} ${Math.round(sat * 100)}% ${Math.round(L * 100)}%) 55%, #121212)`;
  }
  // Spotify's header reads as a bold flat colour: saturated, mid-light.
  sat = sat > .04 ? Math.min(1, Math.max(sat * 1.3, .5)) : sat;
  const L = Math.min(.55, Math.max(.4, l));
  return `hsl(${Math.round(h * 360)} ${Math.round(sat * 100)}% ${Math.round(L * 100)}%)`;
}

/** Fixed palette colours (mixes, browse tiles, Liked Songs) go through the same phone clamp as extracted ones. */
export function phoneHero(color: string): string {
  const rgb = hexRgb(color);
  return rgb ? heroTint(rgb, true)! : color;
}

/** The pixels of a picture, drawn small. Rejects when it cannot be loaded or read. */
function pixels(url: string, size: number): Promise<Uint8ClampedArray> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = size; c.height = size;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, size, size);
        resolve(ctx.getImageData(0, 0, size, size).data);
      } catch (err) { reject(err); } // tainted canvas
    };
    img.onerror = () => reject(new Error('image failed'));
    img.src = url;
  });
}

interface Bin { n: number; r: number; g: number; b: number; h: number; s: number; l: number }
const emptyBin = (): Bin => ({ n: 0, r: 0, g: 0, b: 0, h: 0, s: 0, l: 0 });

// Cover colour the way Spotify picks it: not the average (a night-time photo
// averages to grey) but the most PROMINENT saturated colour. Pixels are
// binned coarsely, each bin scored by population x saturation, and mid-tones
// are favoured so the header stays readable under white text.
//
// The image is drawn on a canvas, so it has to be readable from this page's
// origin. If the canvas is tainted the answer is null and the caller keeps
// what it had.
const cache = new Map<string, Promise<Rgb | null>>();
export function vibrantColor(url: string | null | undefined): Promise<Rgb | null> {
  if (!url) return Promise.resolve(null);
  const had = cache.get(url);
  if (had) return had;
  const p = pixels(url, 40).then((d): Rgb | null => {
    const bins = new Map<number, Bin>();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      const [, s, l] = rgbToHsl(r, g, b);
      if (l < .08 || l > .92) continue;               // near-black / near-white: no
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const e = bins.get(key) ?? emptyBin();
      e.n++; e.r += r; e.g += g; e.b += b; e.s += s; e.l += l;
      bins.set(key, e);
    }
    let best: Bin | null = null, bestScore = -1;
    for (const e of bins.values()) {
      const s = e.s / e.n, l = e.l / e.n;
      const mid = l > .2 && l < .75 ? 1 : .35;
      const score = e.n * (.15 + s) * mid;
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return best ? [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)] : null;
  }).catch(() => null);
  cache.set(url, p);
  return p;
}

// Three colours from a cover for a gradient: the prominent one plus the two
// next most prominent bins that sit far enough away in hue to read as
// different colours. A cover with one dominant colour gets lighter / darker
// shifts of it instead, so the gradient is never three of the same swatch.
const pcache = new Map<string, Promise<string[] | null>>();
export function paletteColors(url: string | null | undefined): Promise<string[] | null> {
  if (!url) return Promise.resolve(null);
  const had = pcache.get(url);
  if (had) return had;
  const p = pixels(url, 48).then((d): string[] | null => {
    const bins = new Map<number, Bin>();
    let total = 0, neutral = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      const [h, s, l] = rgbToHsl(r, g, b);
      total++;
      if (s < .15 || l < .08 || l > .92) neutral++;
      if (l < .08 || l > .94) continue;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const e = bins.get(key) ?? emptyBin();
      e.n++; e.r += r; e.g += g; e.b += b; e.h += h; e.s += s; e.l += l;
      bins.set(key, e);
    }
    // A cover that is mostly white, grey or black (a few coloured specks on
    // a white sleeve) is that, not its specks: white bars with soft grey
    // depth, instead of the specks blown up into green, orange and yellow.
    if (total && neutral / total >= .6) return ['rgb(255,255,255)', 'rgb(226,226,226)', 'rgb(190,190,190)'];
    const ranked = [...bins.values()]
      .map((e) => ({ h: e.h / e.n, s: e.s / e.n, l: e.l / e.n, score: e.n * (.15 + e.s / e.n) * (e.l / e.n > .2 && e.l / e.n < .8 ? 1 : .35) }))
      .sort((a, b) => b.score - a.score);
    const out: { h: number; s: number; l: number }[] = [];
    const hueDist = (a: number, b: number) => { const x = Math.abs(a - b); return Math.min(x, 1 - x); };
    for (const e of ranked) {
      if (out.length >= 3) break;
      if (out.every((o) => hueDist(o.h, e.h) > .08 || Math.abs(o.l - e.l) > .3) && e.s > .12) out.push(e);
    }
    const first = out[0];
    if (!first) return null;
    // Fill up with shifts of the prominent colour.
    while (out.length < 3) out.push({ h: first.h, s: first.s, l: Math.max(.15, Math.min(.85, first.l + (out.length === 1 ? .22 : -.22))) });
    // Light to dark: the visualiser paints stop 0 at the top of the bars.
    out.sort((a, b) => b.l - a.l);
    // The bars sit on a darkened blur of the same cover, so a dark palette
    // (a night-time or sepia sleeve) vanished into it: lift every stop to
    // a readable lightness and give it enough saturation to stay a colour.
    // Softened: saturation held in a pastel-ish band, never neon.
    const floor = [.66, .54, .42];
    return out.map((e, i) => `rgb(${hslToRgb(e.h, Math.min(.62, Math.max(e.s, .38)), Math.max(e.l, floor[i]!)).join(',')})`);
  }).catch((err: unknown) => { console.warn('palette failed', url, err); return null; });
  pcache.set(url, p);
  return p;
}

/**
 * Keep a cover colour visibly tinted: dark art extracts near-black, so the
 * lightness is clamped into an 18-30% band before a card mixes it.
 */
export function clampLightness(rgb: Rgb, lo = 0.18, hi = 0.30): Rgb {
  const [h, s, l] = rgbToHsl(...rgb);
  const nl = Math.min(hi, Math.max(lo, l));
  return nl === l ? rgb : hslToRgb(h, s, nl);
}
