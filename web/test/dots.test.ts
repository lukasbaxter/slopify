import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dotTimes } from '../src/components/nowplaying/dots.ts';
import { phoneLines } from '../src/components/nowplaying/useLyrics.ts';

const bars = Array.from({ length: 16 }, (_, i) => i * 2000);

test('the dots of a break light on the last three bars before the next line', () => {
  // The bar at 20 s is the one the line is sung on.
  assert.deepEqual(dotTimes(9000, 20_100, bars), [14_000, 16_000, 18_000]);
  assert.deepEqual(dotTimes(9000, 13_500, bars), [9000, 10_000, 12_000], 'two bars only: the first dot is lit from the start');
  assert.deepEqual(dotTimes(9000, 18_000), [9000, 12_000, 15_000], 'no bars known');
  const lines = [20_000, 22_000, 24_000].map((startMs) => ({ text: 'a', startMs }));
  assert.deepEqual(phoneLines(lines, undefined, bars)[0]!.dots, [14_000, 16_000, 18_000]);
});
