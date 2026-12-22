// Lyrics timed word by word: how much of each word is lit at a moment of the
// song, so the line being sung fills in from the left. No screen in here:
// only the arithmetic.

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

const within = (t: number, startMs: number, endMs: number) => (endMs > startMs ? Math.min(1, Math.max(0, (t - startMs) / (endMs - startMs))) : t >= startMs ? 1 : 0);

// A word counts as held from this length, when one of its characters takes at least this share of it.
const HELD_MS = 600;
const HELD_SHARE = 0.4;

/**
 * A word that is drawn out: one of its sounds is held ("awaaay"), so a single
 * letter has most of the word's time. Filled letter by letter it races to that
 * letter and then seems stuck on it; such a word is filled evenly instead.
 */
export function held(word: Word): boolean {
  const length = word.endMs - word.startMs;
  return length >= HELD_MS && !!word.chars?.some((c) => c.endMs - c.startMs >= HELD_SHARE * length);
}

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
  if (held(word)) return within(t, word.startMs, word.endMs);
  const edge = (i: number) => (i < 0 ? 0 : cuts?.length === chars.length ? cuts[i]! : (i + 1) / chars.length);
  // The furthest any character has got: times that overlap or run backwards never make the fill go back.
  let far = 0;
  chars.forEach((c, i) => {
    if (t > c.startMs || (t >= c.startMs && c.endMs <= c.startMs)) far = Math.max(far, edge(i - 1) + within(t, c.startMs, c.endMs) * (edge(i) - edge(i - 1)));
  });
  return far;
}
