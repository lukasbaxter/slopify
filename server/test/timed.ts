// Made-up lyrics timed below the line, for the tests.

/** 83450 -> "01:23.45" */
const stamp = (ms: number) => {
  const cs = Math.round(ms / 10);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(cs / 6000))}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}`;
};

/**
 * Lines with their words and characters: each line starts at its time, every
 * character takes 100 ms and a space another 100.
 */
export function timedLines(lines: [startMs: number, text: string][]) {
  return lines.map(([startMs, text]) => {
    let at = startMs;
    const words = text.split(' ').map((word) => {
      const chars = Array.from(word).map((char) => ({ char, startMs: at, endMs: (at += 100) }));
      at += 100;
      return { startMs: chars[0]!.startMs, endMs: chars.at(-1)!.endMs, text: word, chars };
    });
    return { startMs, endMs: words.at(-1)!.endMs, text, words };
  });
}

/**
 * What a Mooi server answers GET /v1/lyrics?timing=char with for a song whose
 * timing it has verified: every field it sends, shaped as it sends them.
 */
export function mooiVerified(lines: [startMs: number, text: string][]) {
  const timed = timedLines(lines);
  return {
    synced: timed.map((l) => `[${stamp(l.startMs)}] ${l.words.map((w) => `<${stamp(w.startMs)}> ${w.text}`).join(' ')} <${stamp(l.endMs)}>`).join('\n'),
    plain: timed.map((l) => l.text).join('\n'),
    instrumental: false,
    verified: true,
    source: 'embedded',
    recording: '0a1b2c3d-1111-4222-8333-444455556666',
    lines: timed,
  };
}

/** The same server for a song it has only the text and line times of. */
export const mooiUnverified = (lines: [startMs: number, text: string][]) => ({
  synced: lines.map(([at, text]) => `[${stamp(at)}] ${text}`).join('\n'),
  plain: lines.map(([, text]) => text).join('\n'),
  instrumental: false,
  verified: false,
  source: 'lrclib',
  recording: null,
  lines: null,
});
