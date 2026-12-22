// The three dots of a break in the singing count down to it: they light one
// by one on the last three bars before the next line, and stay lit.

/** A bar that starts closer than this to the next line is the one it is sung on, not one of the countdown. */
const ON_THE_LINE = 400;

/**
 * When each dot lights (ms), for a break from `from` to `to`. A break with
 * fewer than three bars in it starts with the missing dots lit. Without the
 * song's bars (or none in the break) the dots share the break evenly.
 */
export function dotTimes(from: number, to: number, bars?: readonly number[]): [number, number, number] {
  const inside = (bars ?? []).filter((b) => b >= from && b <= to - ON_THE_LINE).slice(-3);
  if (!inside.length) return [from, from + (to - from) / 3, from + ((to - from) * 2) / 3];
  while (inside.length < 3) inside.unshift(from);
  return [inside[0]!, inside[1]!, inside[2]!];
}
