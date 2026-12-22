import assert from 'node:assert/strict';
import { test } from 'node:test';
import { phoneLines } from '../src/components/nowplaying/useLyrics.ts';

test('a break in the singing starts where a line says it ends', () => {
  const timed = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
  // "b" ends at 9 s and 8 s follow: the break starts at 9. "c" ends 2 s before "d": no break.
  // "d" has no end of its own (it lasts until the next line): the older rule, from its start.
  const input = [timed('a', 2000, 4000), timed('b', 5000, 9000), timed('c', 17_000, 19_000), timed('c2', 20_000, 22_000), timed('c3', 23_000, 25_000), timed('d', 26_000, 45_000), timed('e', 45_000, 49_000)];
  const out = phoneLines(input, 80_000);
  assert.deepEqual(out.map((l) => l.text), ['a', 'b', '♪', 'c', 'c2', 'c3', 'd', '♪', 'e', '♪']);
  assert.deepEqual([out[2]!.startMs, out[7]!.startMs, out[9]!.startMs], [9000, 31_000, 49_000]);
  // After the last line only when 10 s or more of the song are left, and the length is known.
  assert.equal(phoneLines(input, 55_000).length, 9);
  assert.equal(phoneLines(input).length, 9);
});
