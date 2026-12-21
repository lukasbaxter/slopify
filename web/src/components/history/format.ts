// Numbers, dates and durations as the History page words them.
import { language, t } from '../../lib/i18n.ts';

export const fmtN = (n: number | null | undefined) => (n ?? 0).toLocaleString(language());

/** "March 4, 2026": the label of a day of plays. */
export const dayLabel = (at: number) => new Date(at).toLocaleDateString(language(), { month: 'long', day: 'numeric', year: 'numeric' });

export function fromNow(at: number): string {
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (s < 45) return t('a few seconds ago');
  if (s < 90) return t('a minute ago');
  if (s < 2700) return t('{n} minutes ago', { n: Math.round(s / 60) });
  if (s < 5400) return t('an hour ago');
  if (s < 79200) return t('{n} hours ago', { n: Math.round(s / 3600) });
  if (s < 129600) return t('a day ago');
  if (s < 2246400) return t('{n} days ago', { n: Math.round(s / 86400) });
  if (s < 3888000) return t('a month ago');
  if (s < 27993600) return t('{n} months ago', { n: Math.round(s / 2592000) });
  if (s < 47260800) return t('a year ago');
  const y = Math.round(s / 31536000);
  return y === 1 ? t('1 year ago') : t('{n} years ago', { n: y });
}

export const fullDate = (at: number) =>
  new Date(at).toLocaleString(language(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** "2h 5m", "43m". */
export const hm = (secs: number) => { const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m`; };

export const streams = (n: number) => (n === 1 ? t('1 stream') : t('{n} streams', { n: fmtN(n) }));
export const mins = (secs: number) => t('{n} minutes', { n: fmtN(Math.floor(secs / 60)) });

/** Nice axis ticks: 0 .. a rounded max in 3-4 steps. */
export function ticksFor(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) || mag * 10;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

export const shortDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(language(), { month: 'short', day: 'numeric' });

export interface Point { label: string; streams: number; minutes: number }

/** The days of a range as chart points: each day, or summed per week (from Monday) or per month. */
export function bucket(days: readonly { day: string; count: number; minutes: number }[], mode: 'day' | 'week' | 'month'): Point[] {
  if (mode === 'day') return days.map((d) => ({ label: shortDay(d.day), streams: d.count, minutes: d.minutes }));
  const out = new Map<string, Point>();
  for (const d of days) {
    const dt = new Date(`${d.day}T00:00:00`);
    let key: string;
    if (mode === 'month') key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    else { const m = new Date(dt); m.setDate(dt.getDate() - ((dt.getDay() + 6) % 7)); key = m.toISOString().slice(0, 10); }
    const cur = out.get(key) ?? { label: mode === 'month' ? dt.toLocaleDateString(language(), { month: 'short', year: '2-digit' }) : shortDay(key), streams: 0, minutes: 0 };
    cur.streams += d.count; cur.minutes += d.minutes;
    out.set(key, cur);
  }
  return [...out.values()];
}

/** A translated sentence with <b> parts turned back into elements' pieces: [text, bold?] pairs. */
export function boldParts(s: string): [text: string, bold: boolean][] {
  const out: [string, boolean][] = [];
  let last = 0;
  for (const m of s.matchAll(/<b>(.*?)<\/b>/g)) {
    if (m.index > last) out.push([s.slice(last, m.index), false]);
    out.push([m[1] ?? '', true]);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push([s.slice(last), false]);
  return out;
}
