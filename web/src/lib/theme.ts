// The look is four colours; every other colour the styles use is worked out
// from them here and pushed into CSS variables.
import { N_ } from './i18n.ts';

export interface Theme { accent: string; bg: string; surface: string; fg: string }
export const DEFAULT_THEME: Theme = { accent: '#1ed760', bg: '#121212', surface: '#1f1f1f', fg: '#ffffff' };

export const THEME_PRESETS: { name: string; theme: Theme }[] = [
  { name: N_('Classic'), theme: DEFAULT_THEME },
  { name: N_('Midnight'), theme: { accent: '#4c8dff', bg: '#0b1020', surface: '#151d33', fg: '#ffffff' } },
  { name: N_('Ember'), theme: { accent: '#ff7a3d', bg: '#151010', surface: '#241a18', fg: '#fff5ee' } },
  { name: N_('Orchid'), theme: { accent: '#c77dff', bg: '#120f18', surface: '#1e1826', fg: '#ffffff' } },
  { name: N_('Mono'), theme: { accent: '#ffffff', bg: '#000000', surface: '#161616', fg: '#ffffff' } },
  { name: N_('Paper'), theme: { accent: '#1a7f4b', bg: '#f4f1ea', surface: '#ffffff', fg: '#141414' } },
];

type Rgb = [number, number, number];
const clamp = (x: number) => Math.max(0, Math.min(255, Math.round(x)));
function hexToRgb(h: string | undefined): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgb = (h: string): Rgb => hexToRgb(h) ?? [0, 0, 0];
const rgbToHex = (c: number[]) => `#${c.map((x) => clamp(x).toString(16).padStart(2, '0')).join('')}`;
function mix(a: string, b: string, t: number) { const [A, B] = [rgb(a), rgb(b)]; return rgbToHex(A.map((x, i) => x + (B[i]! - x) * t)); }
function isLight(hex: string) { const [r, g, b] = rgb(hex); return (r * 299 + g * 587 + b * 114) / 1000 > 140; }
function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); }
// The label for something filled with this colour: whichever of black and white reads.
const inkOn = (hex: string) => (contrast(hex, '#000000') >= contrast(hex, '#ffffff') ? '#000000' : '#ffffff');

/** Pushes a theme into the CSS variables the whole app is painted from. */
export function applyTheme(theme: Partial<Theme> | null | undefined) {
  // A colour that is not a colour (a hand-edited pref) falls back to the default one.
  const t: Theme = { ...DEFAULT_THEME };
  for (const k of Object.keys(DEFAULT_THEME) as (keyof Theme)[]) if (theme && hexToRgb(theme[k])) t[k] = theme[k]!;
  const s = document.documentElement.style;
  const light = isLight(t.bg);
  const fgDim = mix(t.fg, t.bg, light ? 0.28 : 0.3);
  const set = (k: string, v: string) => s.setProperty(k, v);
  // Fills keep the theme's own accent. As text (the playing song, links) it has
  // to read on a light page's hovered row, so a pale one gets a darker ink, and
  // a lighter one for the places that stay dark.
  let ink = t.accent;
  if (light) for (let i = 0; i < 12 && contrast(ink, mix(t.bg, t.fg, 0.2)) < 4.5; i++) ink = mix(ink, '#000000', 0.1);
  set('--accent', t.accent);
  set('--accent-rgb', rgb(t.accent).join(','));
  set('--accent-ink', ink);
  set('--accent-on-dark', light ? mix(t.accent, '#ffffff', 0.45) : t.accent);
  set('--accent-hover', mix(t.accent, light ? '#000000' : '#ffffff', 0.12));
  set('--accent-press', mix(t.accent, '#000000', 0.12));
  set('--seek-accent', t.accent);
  set('--on-accent', inkOn(t.accent));
  set('--on-fg', inkOn(t.fg));
  set('--bg-base', t.bg);
  set('--bg-highlight', t.surface);
  set('--bg-elevated', t.surface);
  set('--bg-elevated-hi', mix(t.surface, t.fg, 0.08));
  set('--card', mix(t.bg, t.surface, 0.5));
  set('--card-hover', mix(t.surface, t.fg, 0.06));
  set('--tint', light ? '#0000001a' : '#ffffff1a');
  set('--tint-hi', light ? '#00000024' : '#ffffff24');
  set('--tint-press', light ? '#00000036' : '#ffffff36');
  set('--fg', t.fg);
  set('--fg-dim', fgDim);
  set('--fg-chrome', fgDim);
  set('--fg-rgb', rgb(t.fg).join(','));
  // The theme's own ink, for a sheet that opens inside a dark place and has to get it back.
  set('--theme-fg', t.fg);
  set('--theme-fg-rgb', rgb(t.fg).join(','));
  set('--theme-fg-dim', fgDim);
  set('--theme-on-fg', inkOn(t.fg));
  set('--fg-sub', light ? fgDim : '#a7a7a7');
  set('--fg-faint', light ? fgDim : '#727272');
  set('--black', light ? mix(t.bg, t.fg, 0.05) : '#000');
  // Fixed greys from the dark design, as tokens: same values on a dark theme.
  set('--page', light ? t.bg : '#121212');
  set('--page-rgb', light ? rgb(t.bg).join(',') : '18,18,18');
  set('--chip', light ? mix(t.surface, t.fg, 0.08) : '#2a2a2a');
  set('--field', light ? mix(t.surface, t.fg, 0.05) : '#1f1f1f');
  set('--sheet', light ? t.surface : '#282828');
  set('--green', light ? ink : '#1ed760');
  set('--danger', light ? '#b3261e' : '#f3727f');
  set('--danger-bg', light ? '#fbe4e2' : '#2a1618');
  s.colorScheme = light ? 'light' : 'dark';
  document.documentElement.dataset.light = light ? '1' : '';
}

export function themeEquals(a: Partial<Theme> | null | undefined, b: Partial<Theme> | null | undefined) {
  const [A, B] = [{ ...DEFAULT_THEME, ...(a || {}) }, { ...DEFAULT_THEME, ...(b || {}) }];
  return (['accent', 'bg', 'surface', 'fg'] as const).every((k) => A[k].toLowerCase() === B[k].toLowerCase());
}
