// Lyrics timed word by word: how much of each word is lit at a moment of the
// song, so the line being sung fills in from the left. No screen in here:
// only the arithmetic.

import type { Backing, Line } from './useLyrics.ts';

export interface Word {
  startMs: number;
  endMs: number;
  text: string;
  /** Every character with its own time, when the source has that. */
  chars?: { char: string; startMs: number; endMs: number }[];
}

/** A word and where its letters are in the line's text. */
export interface Piece {
  from: number;
  to: number;
  word: Word;
  /** The word lights all at once when it starts: text written right to left is not filled from the left. */
  whole: boolean;
}

// Hebrew, Arabic, Syriac, Thaana, N'Ko and their presentation forms.
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

/**
 * Where each word is in the line, in order. Null when the words are not the
 * line's (one is missing, or there are none): the line then lights as a whole,
 * as lyrics timed by the line do.
 */
export function place(text: string, words: readonly Word[]): Piece[] | null {
  if (!words.length) return null;
  const whole = RTL.test(text);
  const out: Piece[] = [];
  let at = 0;
  for (const word of words) {
    const from = word.text ? text.indexOf(word.text, at) : -1;
    if (from < 0) return null;
    at = from + word.text.length;
    out.push({ from, to: at, word, whole });
  }
  return out;
}

/** As `place`, and when the words are not the line's, the whole line as one word: it fills evenly from its start to its end. */
export function placeAll(line: { text: string; startMs: number; endMs: number; words: readonly Word[] }): Piece[] {
  return place(line.text, line.words) ?? [{ from: 0, to: line.text.length, word: { startMs: line.startMs, endMs: line.endMs, text: line.text }, whole: RTL.test(line.text) }];
}

const within = (t: number, startMs: number, endMs: number) => (endMs > startMs ? Math.min(1, Math.max(0, (t - startMs) / (endMs - startMs))) : t >= startMs ? 1 : 0);

/**
 * How much of a word is lit at `t`, from 0 (nothing) to 1 (all of it).
 * By its characters where they have times, else evenly over the word. Between
 * two characters it holds. `cuts`: where each character ends across the
 * word's width (0..1), as measured on the screen; without, all are equally wide.
 */
export function lit(piece: Piece, t: number, cuts?: readonly number[]): number {
  const { word } = piece;
  if (t < word.startMs) return 0;
  if (piece.whole || t >= word.endMs) return 1;
  const chars = word.chars;
  // Characters count only when they spell the word.
  if (!chars?.length || chars.map((c) => c.char).join('') !== word.text) return within(t, word.startMs, word.endMs);
  const edge = (i: number) => (i < 0 ? 0 : cuts?.length === chars.length ? cuts[i]! : (i + 1) / chars.length);
  // The furthest any character has got: times that overlap or run backwards never make the fill go back.
  let far = 0;
  chars.forEach((c, i) => {
    if (t > c.startMs || (t >= c.startMs && c.endMs <= c.startMs)) far = Math.max(far, edge(i - 1) + within(t, c.startMs, c.endMs) * (edge(i) - edge(i - 1)));
  });
  return far;
}

interface Timed { text: string; startMs: number; endMs: number; words: Word[]; voice?: 'backing'; harmony?: boolean }

/**
 * Timed lines as the view shows them: the lead's lines, each with the backing
 * lines that start while it is the line being sung (before the first lead
 * line: with the first).
 */
export function withBacking(timed: readonly Timed[]): Line[] {
  const lines: Line[] = [];
  const early: Backing[] = [];
  for (const { text, startMs, endMs, words, voice, harmony } of [...timed].sort((a, b) => a.startMs - b.startMs)) {
    if (voice !== 'backing') { lines.push({ text, startMs, endMs, words, ...(harmony && { harmony }) }); continue; }
    const to = lines.at(-1);
    if (to) (to.backing ??= []).push({ text, startMs, endMs, words });
    else early.push({ text, startMs, endMs, words });
  }
  if (early.length && lines[0]) lines[0].backing = [...early, ...(lines[0].backing ?? [])];
  return lines;
}
