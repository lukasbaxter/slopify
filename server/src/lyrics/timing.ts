// Lyrics timed below the line: every word of a line and, where a source has
// it, every character of a word, in milliseconds. What a line that fills in
// as it is sung is drawn from.
import { gunzipSync, gzipSync } from 'node:zlib';
import { isSynced, parseLrc, type LyricLine } from './lrc.ts';
import type { LyricsFound } from '../plugins/api.ts';
import type { Found } from './lyrics.ts';

export interface TimedChar { char: string; startMs: number; endMs: number }
export interface TimedWord { startMs: number; endMs: number; text: string; chars?: TimedChar[] }
export interface TimedLine { startMs: number; endMs: number; text: string; words: TimedWord[] }
export interface Timing { verified: boolean; source: string; lines: TimedLine[] }

const ms = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** A start and an end that make sense, or null. An end before its start is the start. */
function span(raw: { startMs?: unknown; endMs?: unknown }): { startMs: number; endMs: number } | null {
  const startMs = ms(raw.startMs);
  if (startMs === null) return null;
  return { startMs, endMs: Math.max(startMs, ms(raw.endMs) ?? startMs) };
}

function cleanWord(raw: unknown): TimedWord | null {
  const w = raw as Partial<TimedWord> | null;
  const at = w && span(w);
  if (!at || typeof w.text !== 'string' || !w.text.trim()) return null;
  const word: TimedWord = { ...at, text: w.text };
  // Characters count only when every one has a time and together they spell the word.
  const chars = Array.isArray(w.chars)
    ? w.chars.map((c: Partial<TimedChar> | null) => (c && typeof c.char === 'string' && span(c) ? { char: c.char, ...span(c)! } : null))
    : [];
  if (chars.length && chars.every((c) => c) && chars.map((c) => c!.char).join('') === word.text) word.chars = chars as TimedChar[];
  return word;
}

/**
 * What a plugin gave, checked: whole milliseconds, nothing ending before it
 * starts, lines in order. Null when it holds no timed word at all.
 */
export function cleanTiming(raw: unknown): Timing | null {
  const t = raw as Partial<Timing> | null;
  if (!t || !Array.isArray(t.lines)) return null;
  const lines: TimedLine[] = [];
  for (const l of t.lines as (Partial<TimedLine> | null)[]) {
    if (!l || typeof l.text !== 'string') continue;
    const words = (Array.isArray(l.words) ? l.words : []).map(cleanWord).filter((w) => w !== null);
    // A line without a time of its own runs from its first word to its last.
    const at = span(l) ?? (words.length ? { startMs: words[0]!.startMs, endMs: words[0]!.startMs } : null);
    if (!at || !(l.text.trim() || words.length)) continue;
    lines.push({ startMs: at.startMs, endMs: Math.max(at.endMs, ...words.map((w) => w.endMs)), text: l.text, words });
  }
  if (!lines.some((l) => l.words.length)) return null;
  lines.sort((a, b) => a.startMs - b.startMs);
  return { verified: t.verified === true, source: typeof t.source === 'string' ? t.source : '', lines };
}

/** What a plugin answered, as lyrics. Null: nothing in it. */
export function fromPlugin(found: LyricsFound | null): Found | null {
  if (!found) return null;
  if (found.instrumental) return { kind: 'instrumental', lines: [] };
  // `timing` left out stays left out: "this source never times that way" is not "it has none".
  const timing = found.timing === undefined ? {} : { timing: cleanTiming(found.timing) };
  let lines = parseLrc(found.synced || found.plain || '').filter((l) => l.text || l.startMs !== null);
  // Timing alone is lyrics too: its lines are the lines.
  if (!lines.some((l) => l.text)) lines = (timing.timing?.lines ?? []).map((l) => ({ startMs: l.startMs, text: l.text }));
  if (!lines.some((l) => l.text)) return null;
  return { kind: isSynced(lines) ? 'synced' : 'plain', lines, ...timing };
}

/**
 * Timing for lyrics that have a time per line and nothing finer: every line is
 * filled at one speed, from its time until the next line, or for as long as a
 * line of its length takes (80 ms a character, 1.5 to 8 s) when the next is
 * further off. Not what is sung letter by letter; what a line sung evenly would be.
 */
export function estimated(lines: LyricLine[]): Timing | null {
  if (!isSynced(lines)) return null;
  const timed = lines.filter((l): l is LyricLine & { startMs: number } => l.startMs !== null).sort((a, b) => a.startMs - b.startMs);
  const out: TimedLine[] = timed.map((line, i) => {
    const startMs = line.startMs;
    const next = timed.slice(i + 1).find((l) => l.startMs > startMs)?.startMs ?? Infinity;
    const chars = Array.from(line.text.trim()).length;
    if (!chars) return { startMs, endMs: startMs, text: line.text, words: [] };
    const endMs = Math.round(Math.min(next, startMs + Math.min(8000, Math.max(1500, chars * 80))));
    // Each word gets the share of the line that its letters are of the line's letters.
    const found = [...line.text.matchAll(/\S+/gu)];
    const letters = found.reduce((n, w) => n + Array.from(w[0]).length, 0);
    let at = 0;
    const words = found.map((w) => {
      const from = Math.round(startMs + ((endMs - startMs) * at) / letters);
      at += Array.from(w[0]).length;
      return { startMs: from, endMs: Math.round(startMs + ((endMs - startMs) * at) / letters), text: w[0] };
    });
    return { startMs, endMs, text: line.text, words };
  });
  return out.some((l) => l.words.length) ? { verified: false, source: 'estimate', lines: out } : null;
}

const bag = (texts: string[]) => {
  const words = new Map<string, number>();
  for (const w of texts.join(' ').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/)) {
    if (w) words.set(w, (words.get(w) ?? 0) + 1);
  }
  return words;
};

/**
 * Whether the timing is of the lyrics the song has: the same words, give or
 * take a few (spelling, an "oh" more or less). Timing of other words (a
 * translation in the .lrc, another version of the song) is not shown.
 */
export function sameWords(lines: LyricLine[], timing: Timing): boolean {
  const a = bag(lines.map((l) => l.text));
  const b = bag(timing.lines.map((l) => l.text));
  let shared = 0, total = 0;
  for (const [word, n] of a) {
    shared += Math.min(n, b.get(word) ?? 0);
    total += n;
  }
  for (const n of b.values()) total += n;
  return total > 0 && (2 * shared) / total >= 0.8;
}

export const pack = (lines: TimedLine[]): Uint8Array => gzipSync(JSON.stringify(lines));
export const unpack = (packed: Uint8Array): TimedLine[] => JSON.parse(gunzipSync(packed).toString('utf8'));
