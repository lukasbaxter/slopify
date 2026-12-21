import { t } from './i18n.ts';

/** 3:07, or 1:02:45. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** "1 hr 12 min", "43 min 10 sec": the length of an album or playlist. */
export function longDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return h ? t('{h} hr {m} min', { h, m }) : t('{m} min {sec} sec', { m, sec });
}

export const songCount = (n: number) => (n === 1 ? t('1 song') : t('{n} songs', { n: n.toLocaleString() }));
