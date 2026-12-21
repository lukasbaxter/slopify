// The visualizer styles that are drawn by hand, not by the spectrum engine.

type Canvas2D = CanvasRenderingContext2D;

// --- hand-drawn styles -------------------------------------------------------
// Both take the band levels (0..1, low to high), keep their own state between
// frames, and draw on a transparent canvas in the chosen colours.
type Pt = [x: number, y: number];
export interface DrawnState { hist?: number[][]; bass?: number; rot?: number }
export type Drawer = (cx: Canvas2D, w: number, h: number, levels: ArrayLike<number>, st: DrawnState, colors: string[]) => void;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
// n points from the band levels, linearly resampled, lifted on a curve (the
// analyser's levels read low).
function resample(v: ArrayLike<number>, n: number): number[] {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * (v.length - 1), j = Math.floor(x), f = x - j;
    out[i] = Math.pow(Math.max(0, lerp(v[j] || 0, v[Math.min(v.length - 1, j + 1)] || 0, f)), 0.75);
  }
  return out;
}
// A smooth path through points (quadratic curves through the midpoints).
function smoothPath(cx: Canvas2D, pts: Pt[], closed: boolean) {
  const n = pts.length; if (n < 2) return;
  const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  if (closed) {
    const m = mid(pts[n - 1]!, pts[0]!); cx.moveTo(m[0], m[1]);
    for (let i = 0; i < n; i++) { const p = pts[i]!, q = pts[(i + 1) % n]!, mm = mid(p, q); cx.quadraticCurveTo(p[0], p[1], mm[0], mm[1]); }
    cx.closePath();
  } else {
    cx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < n - 1; i++) { const mm = mid(pts[i]!, pts[i + 1]!); cx.quadraticCurveTo(pts[i]![0], pts[i]![1], mm[0], mm[1]); }
    cx.lineTo(pts[n - 1]![0], pts[n - 1]![1]);
  }
}
const withAlpha = (color: string | undefined, a: number) => {
  const c = color || '#fff';
  const m = /^rgba?\(([^)]+)\)/.exec(c);
  if (m) { const [r, g, b] = m[1]!.split(',').map((x) => parseFloat(x)); return `rgba(${r},${g},${b},${a})`; }
  let hex = c.replace('#', ''); if (hex.length === 3) hex = hex.split('').map((x) => x + x).join('');
  const n = parseInt(hex, 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const hGradient = (cx: Canvas2D, x0: number, x1: number, colors: string[], a: number) => {
  const g = cx.createLinearGradient(x0, 0, x1, 0);
  colors.forEach((c, i) => g.addColorStop(colors.length === 1 ? 0 : i / (colors.length - 1), withAlpha(c, a)));
  return g;
};

export const DRAWERS: Record<'aurora' | 'orb', Drawer> = {
  // Aurora: the spectrum as one smooth wave mirrored about the middle, glowing,
  // with two fainter echoes of a moment ago behind it.
  aurora(cx, w, h, levels, st, colors) {
    const N = 56, pts = resample(levels, N);
    const hist = st.hist ??= []; hist.unshift(pts); if (hist.length > 14) hist.length = 14;
    cx.clearRect(0, 0, w, h);
    const x0 = w * 0.06, x1 = w * 0.94, mid = h * 0.5, amp = h * 0.34;
    const layer = (vals: number[], alpha: number, glow: number, line: boolean) => {
      // Taper the ends so the wave rises out of the middle line and back.
      const top = vals.map((v, i): Pt => { const t = i / (N - 1), edge = Math.sin(Math.PI * t); return [lerp(x0, x1, t), mid - v * amp * (0.35 + 0.65 * edge) - 1]; });
      const bot = top.map(([x, y]): Pt => [x, mid + (mid - y)]).reverse();
      cx.save();
      cx.beginPath(); smoothPath(cx, top, false); smoothPath(cx, bot, false); cx.closePath();
      cx.fillStyle = hGradient(cx, x0, x1, colors, alpha);
      cx.shadowColor = withAlpha(colors[Math.floor(colors.length / 2)], 0.8); cx.shadowBlur = glow;
      cx.fill();
      if (line) {
        cx.shadowBlur = glow * 0.6; cx.lineWidth = 1.4; cx.strokeStyle = hGradient(cx, x0, x1, colors, 0.95);
        cx.beginPath(); smoothPath(cx, top, false); cx.stroke();
        cx.beginPath(); smoothPath(cx, bot, false); cx.stroke();
      }
      cx.restore();
    };
    cx.globalCompositeOperation = 'lighter';
    if (hist[13]) layer(hist[13], 0.06, 0, false);
    if (hist[6]) layer(hist[6], 0.1, 0, false);
    layer(pts, 0.22, 28, true);
    cx.globalCompositeOperation = 'source-over';
    // The middle line: a hairline.
    cx.fillStyle = 'rgba(255,255,255,0.08)'; cx.fillRect(x0, mid - 0.5, x1 - x0, 1);
  },

  // Orb: a soft glowing sphere that swells with the bass; its edge ripples
  // smoothly with the rest, mirrored left and right.
  orb(cx, w, h, levels, st, colors) {
    cx.clearRect(0, 0, w, h);
    const N = 36, vals = resample(levels, N);
    const bass = (vals[0]! + vals[1]! + vals[2]! + vals[3]!) / 4;
    const swell = st.bass = lerp(st.bass ?? bass, bass, 0.25);
    const rot = st.rot = ((st.rot || 0) + 0.0015) % (Math.PI * 2); // a slow drift, so the shape never sits still
    const cx0 = w / 2, cy0 = h * 0.5, base = Math.min(w, h) * 0.2, R = base * (0.92 + swell * 0.3);
    const P = 96, pts: Pt[] = [], outer: Pt[] = [];
    for (let k = 0; k < P; k++) {
      const a = (k / P) * Math.PI * 2;
      // Mirrored: the same band on both sides, bass at the bottom, treble on top.
      const u = Math.abs(((a + rot) % (Math.PI * 2)) - Math.PI) / Math.PI;
      const x = (1 - u) * (N - 1), j = Math.floor(x), f = x - j;
      const v = lerp(vals[j]!, vals[Math.min(N - 1, j + 1)]!, f);
      const r = R * (1 + v * 0.28);
      pts.push([cx0 + Math.sin(a) * r, cy0 + Math.cos(a) * r]);
      outer.push([cx0 + Math.sin(a) * (r * 1.18 + 6), cy0 + Math.cos(a) * (r * 1.18 + 6)]);
    }
    const c0 = colors[0], c1 = colors[Math.floor(colors.length / 2)], c2 = colors[colors.length - 1];
    // The glow behind it.
    cx.save();
    const glow = cx.createRadialGradient(cx0, cy0, R * 0.2, cx0, cy0, R * 2.4);
    glow.addColorStop(0, withAlpha(c1, 0.22)); glow.addColorStop(1, 'rgba(0,0,0,0)');
    cx.fillStyle = glow; cx.fillRect(0, 0, w, h);
    // The body: colour from one side to the other, deeper toward the rim.
    cx.beginPath(); smoothPath(cx, pts, true);
    const body = cx.createLinearGradient(cx0 - R, cy0 - R, cx0 + R, cy0 + R);
    body.addColorStop(0, withAlpha(c0, 0.85)); body.addColorStop(0.5, withAlpha(c1, 0.7)); body.addColorStop(1, withAlpha(c2, 0.85));
    cx.shadowColor = withAlpha(c1, 0.9); cx.shadowBlur = 50 + swell * 40;
    cx.fillStyle = body; cx.fill();
    cx.shadowBlur = 0;
    // Depth: darker toward the edge, a glass highlight up and to the left.
    const shade = cx.createRadialGradient(cx0, cy0, R * 0.3, cx0, cy0, R * 1.3);
    shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,0.45)');
    cx.fillStyle = shade; cx.fill();
    const hl = cx.createRadialGradient(cx0 - R * 0.35, cy0 - R * 0.4, 0, cx0 - R * 0.35, cy0 - R * 0.4, R * 0.7);
    hl.addColorStop(0, 'rgba(255,255,255,0.35)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
    cx.fillStyle = hl; cx.fill();
    cx.strokeStyle = 'rgba(255,255,255,0.25)'; cx.lineWidth = 1; cx.stroke();
    // The halo line around it.
    cx.beginPath(); smoothPath(cx, outer, true);
    cx.strokeStyle = withAlpha(c1, 0.35); cx.lineWidth = 1.2; cx.stroke();
    cx.restore();
  },
};
