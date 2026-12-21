// The History page's data: the statistics of each range, the plays newest
// first, and the imported listens that have no song in the library yet.
import { type Answer, call, routes } from '../api/client.ts';
import { N_ } from '../lib/i18n.ts';
import { createStore, kept } from '../lib/store.ts';
import { onChange } from './session.ts';

export type Range = 'today' | 'week' | '4w' | '6m' | 'year' | 'all';
export type Stats = Answer<typeof routes.historyStats>;
export type Play = Answer<typeof routes.history>[number];
export type Unmatched = Answer<typeof routes.unmatched>;
export type UnmatchedSong = Unmatched['items'][number];

// Range labels and the section-description suffix, verbatim from stats.fm.
export const RANGES: [key: Range, label: string, suffix: string][] = [
  ['today', N_('today'), N_('from today')],
  ['week', N_('this week'), N_('from this week')],
  ['4w', N_('4 weeks'), N_('from the past 4 weeks')],
  ['6m', N_('6 months'), N_('from the past 6 months')],
  ['year', String(new Date().getFullYear()), N_('from this year')],
  ['all', N_('lifetime'), ''],
];

const RANGE_KEY = 'slopify.histRange';
const keptRange = kept.read<Range>(RANGE_KEY, '4w');
export const range = createStore<Range>(RANGES.some((r) => r[0] === keptRange) ? keptRange : '4w');
range.subscribe(() => kept.write(RANGE_KEY, range.get()));

// --- statistics -------------------------------------------------------------

/** Per range: the numbers, or why they could not be read. Missing: not asked yet. */
export const stats = createStore<Partial<Record<Range, Stats | { error: string }>>>({});
// Raised when everything is read afresh, so an answer that was on its way is not kept.
let epoch = 0;

const asking = new Set<string>();

export async function loadStats(which: Range) {
  const asked = epoch;
  if (stats.get()[which] || asking.has(`${asked}:${which}`)) return;
  asking.add(`${asked}:${which}`);
  let got: Stats | { error: string };
  try {
    got = await call(routes.historyStats, { query: { range: which, tzOffset: new Date().getTimezoneOffset() } });
  } catch (e) {
    got = { error: e instanceof Error ? e.message : String(e) };
  }
  asking.delete(`${asked}:${which}`);
  if (asked === epoch) stats.set((all) => ({ ...all, [which]: got }));
}

// --- plays ------------------------------------------------------------------

interface Plays { rows: Play[] | null; more: boolean; done: boolean }
export const plays = createStore<Plays>({ rows: null, more: false, done: false });

export async function loadPlays() {
  const asked = epoch;
  const rows = await call(routes.history).catch((): Play[] => []);
  if (asked === epoch) plays.set({ rows, more: false, done: false });
}

export async function loadMorePlays() {
  const now = plays.get();
  const last = now.rows?.[now.rows.length - 1];
  if (!last || now.more || now.done) return;
  const asked = epoch;
  plays.set({ ...now, more: true });
  try {
    const next = await call(routes.history, { query: { before: last.at } });
    if (asked === epoch) plays.set((p) => ({ rows: [...(p.rows ?? []), ...next], more: false, done: !next.length }));
  } catch {
    // keep what we have
    if (asked === epoch) plays.set((p) => ({ ...p, more: false }));
  }
}

// --- imported listens without a song ----------------------------------------

export const unmatched = createStore<Unmatched | null>(null);

export async function loadUnmatched() {
  const asked = epoch;
  const got = await call(routes.unmatched).catch((): Unmatched => ({ items: [], total: 0, listens: 0 }));
  if (asked === epoch) unmatched.set(got);
}

export async function loadMoreUnmatched() {
  const now = unmatched.get();
  if (!now || now.items.length >= now.total) return;
  const asked = epoch;
  const next = await call(routes.unmatched, { query: { offset: now.items.length } });
  if (asked === epoch) unmatched.set((u) => (u ? { ...next, items: [...u.items, ...next.items] } : next));
}

// --- everything again -------------------------------------------------------

let open = false;
/** Reads the page's data afresh: when it opens, and after the history changed. */
export function refreshHistory() {
  epoch++;
  stats.set({});
  void loadStats(range.get());
  void loadPlays();
  void loadUnmatched();
}
export function openHistory(): () => void {
  open = true;
  plays.set({ rows: null, more: false, done: false });
  unmatched.set(null);
  refreshHistory();
  return () => { open = false; };
}
// Another device imported, matched or deleted.
onChange('history', () => { if (open) refreshHistory(); });

// --- moving a history in and out ----------------------------------------------

export type ImportResult = Answer<typeof routes.importHistory>;

/** Sends one export file. What it is, is read from the file, so it goes as plain bytes. */
export const importFile = (file: File): Promise<ImportResult> =>
  call(routes.importHistory, { body: file.slice(0, file.size, 'application/octet-stream') });

export const resetHistory = () => call(routes.resetHistory);
export const matchSong = (key: string, trackId: string) => call(routes.matchUnmatched, { body: { key, trackId } });
export const matchCollection = (body: { kind: 'album' | 'artist'; targetId: string; sourceName: string; sourceArtist?: string }) =>
  call(routes.matchUnmatchedCollection, { body });
