import assert from 'node:assert/strict';
import test from 'node:test';
import { lit, place, type Piece, type Word } from '../src/components/nowplaying/karaoke.ts';

/** A word whose characters each take 100 ms from `startMs`. */
const word = (text: string, startMs: number): Word => ({
  text, startMs, endMs: startMs + 100 * text.length,
  chars: Array.from(text).map((char, i) => ({ char, startMs: startMs + 100 * i, endMs: startMs + 100 * (i + 1) })),
});
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const fills = (pieces: Piece[], t: number) => pieces.map((p) => Number(lit(p, t).toFixed(3)));

test('words are found in their line, in order', () => {
  const line = 'Wait, wait  for the tide';
  const pieces = place(line, [word('Wait,', 0), word('wait', 600), word('for', 1100), word('the', 1500), word('tide', 1900)])!;
  assert.deepEqual(pieces.map((p) => [p.from, p.to]), [[0, 5], [6, 10], [12, 15], [16, 19], [20, 24]]);
  assert.deepEqual(pieces.map((p) => line.slice(p.from, p.to)), ['Wait,', 'wait', 'for', 'the', 'tide']);
  // The same word twice is the first, then the next.
  assert.deepEqual(place('la la la', [word('la', 0), word('la', 300), word('la', 600)])!.map((p) => p.from), [0, 3, 6]);
  // An empty line, a line without words, words that are not the line's: lit as a whole line.
  assert.equal(place('', []), null);
  assert.equal(place('ooh', []), null);
  assert.equal(place('Hello there', [word('Hello', 0), word('you', 600)]), null);
  assert.equal(place('there Hello', [word('Hello', 0), word('there', 600)]), null);
  assert.equal(place('Hello', [{ text: '', startMs: 0, endMs: 1 }]), null);
});

test('a line fills in character by character, and holds between words', () => {
  const pieces = place('Hey you', [word('Hey', 1000), word('you', 2000)])!;
  assert.deepEqual(fills(pieces, 0), [0, 0]);
  assert.deepEqual(fills(pieces, 999), [0, 0]);
  assert.deepEqual(fills(pieces, 1000), [0, 0]);
  assert.deepEqual(fills(pieces, 1050), [0.167, 0], 'half of the first of three characters');
  assert.deepEqual(fills(pieces, 1100), [0.333, 0]);
  assert.deepEqual(fills(pieces, 1250), [0.833, 0]);
  assert.deepEqual(fills(pieces, 1300), [1, 0]);
  assert.deepEqual(fills(pieces, 1700), [1, 0], 'between the words nothing moves');
  assert.deepEqual(fills(pieces, 2150), [1, 0.5]);
  assert.deepEqual(fills(pieces, 99_000), [1, 1], 'a long break after the line: it stays lit');
});

test('between two characters of a word the fill holds', () => {
  const w: Word = { text: 'oh', startMs: 0, endMs: 1000, chars: [{ char: 'o', startMs: 0, endMs: 200 }, { char: 'h', startMs: 800, endMs: 1000 }] };
  const [p] = place('oh', [w])!;
  near(lit(p!, 100), 0.25);
  near(lit(p!, 200), 0.5);
  near(lit(p!, 500), 0.5);
  near(lit(p!, 900), 0.75);
  near(lit(p!, 1000), 1);
});

test('characters are as wide as they were measured', () => {
  const [p] = place('il', [word('il', 0)])!;
  near(lit(p!, 50), 0.25);
  near(lit(p!, 50, [0.2, 1]), 0.1);
  near(lit(p!, 150, [0.2, 1]), 0.6);
  // A measurement of another word is not used.
  near(lit(p!, 50, [0.2, 0.5, 1]), 0.25);
});

test('a word without character times fills evenly; one with no length lights at once', () => {
  const [p] = place('slowly', [{ text: 'slowly', startMs: 1000, endMs: 3000 }])!;
  assert.deepEqual([500, 1000, 1500, 2500, 3000, 4000].map((t) => lit(p!, t)), [0, 0, 0.25, 0.75, 1, 1]);
  const [q] = place('x', [{ text: 'x', startMs: 1000, endMs: 1000 }])!;
  assert.deepEqual([999, 1000, 1001].map((t) => lit(q!, t)), [0, 1, 1]);
  // Characters that do not spell the word, or have none: the word's own times.
  const [r] = place('abcd', [{ text: 'abcd', startMs: 0, endMs: 400, chars: [{ char: 'a', startMs: 0, endMs: 399 }] }])!;
  near(lit(r!, 200), 0.5);
  const [s] = place('abcd', [{ text: 'abcd', startMs: 0, endMs: 400, chars: [] }])!;
  near(lit(s!, 100), 0.25);
});

test('times that overlap or run backwards never make the fill go back', () => {
  const w: Word = { text: 'abc', startMs: 0, endMs: 600, chars: [
    { char: 'a', startMs: 0, endMs: 300 }, { char: 'b', startMs: 100, endMs: 200 }, { char: 'c', startMs: 150, endMs: 600 },
  ] };
  const [p] = place('abc', [w])!;
  let last = 0;
  for (let t = 0; t <= 700; t += 10) {
    const f = lit(p!, t);
    assert.ok(f >= last && f <= 1, `at ${t}: ${f} after ${last}`);
    last = f;
  }
  assert.equal(last, 1);
  // A character with no length counts from its moment on.
  const [q] = place('ab', [{ text: 'ab', startMs: 0, endMs: 500, chars: [{ char: 'a', startMs: 100, endMs: 100 }, { char: 'b', startMs: 300, endMs: 400 }] }])!;
  assert.deepEqual([50, 100, 200, 350, 450, 500].map((t) => lit(q!, t)), [0, 0.5, 0.5, 0.75, 1, 1]);
  // Two words sung over each other each fill in their own time.
  const both = place('you me', [word('you', 0), word('me', 100)])!;
  assert.deepEqual(fills(both, 200), [0.667, 0.5]);
});

test('text written right to left lights word by word', () => {
  const pieces = place('שלום עולם', [word('שלום', 1000), word('עולם', 2000)])!;
  assert.deepEqual(pieces.map((p) => p.whole), [true, true]);
  assert.deepEqual(fills(pieces, 999), [0, 0]);
  assert.deepEqual(fills(pieces, 1050), [1, 0]);
  assert.deepEqual(fills(pieces, 2000), [1, 1]);
  assert.equal(place('مرحبا بالعالم', [word('مرحبا', 0), word('بالعالم', 900)])![0]!.whole, true);
  assert.equal(place('Hello world', [word('Hello', 0), word('world', 900)])![0]!.whole, false);
});

test('characters outside the basic plane count as one each', () => {
  const [p] = place('a🎵', [word('a🎵', 0)])!;
  assert.deepEqual([p!.from, p!.to], [0, 3]);
  near(lit(p!, 150), 0.75);
});

test('a backing voice goes with the lead line it starts in, and a harmony stays on its line', async () => {
  const { withBacking, placeAll } = await import('../src/components/nowplaying/karaoke.ts');
  const line = (text: string, startMs: number, endMs: number, more: object = {}) => ({ text, startMs, endMs, words: [], ...more });
  const lines = withBacking([
    line('ooh', 0, 500, { voice: 'backing' }),
    line('The weekend we were in love', 1000, 3000),
    line('We can go anywhere', 9000, 11000, { harmony: true }),
    line('The weekend we were in love', 4000, 6000, { voice: 'backing' }),
    line('are you there', 10000, 10800, { voice: 'backing' }),
    line('are you there', 12000, 12800, { voice: 'backing' }),
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['The weekend we were in love', 'We can go anywhere']);
  assert.deepEqual(lines[0]!.backing!.map((b) => [b.text, b.startMs]), [['ooh', 0], ['The weekend we were in love', 4000]]);
  assert.deepEqual(lines[1]!.backing!.map((b) => b.startMs), [10000, 12000]);
  assert.equal(lines[1]!.harmony, true);
  assert.equal(lines[0]!.harmony, undefined);
  // Without words of its own, a backing line fills evenly from its start to its end.
  const [piece] = placeAll(lines[1]!.backing![0]!);
  near(lit(piece!, 10400), 0.5);
});
