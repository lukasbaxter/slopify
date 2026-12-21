// The LRC lyrics format, read and written.
//
//   [00:12.30]A line of the song
//   [00:12.30][01:40.00]A line sung twice
//   [00:12.30]<00:12.30>Word <00:12.80>by <00:13.10>word<00:13.60>
//
// The third form ("enhanced" LRC) times pieces inside a line: words, or
// single characters for karaoke. Tag lines ([ar:], [ti:]) are dropped and
// [offset:] is applied.

export interface LyricPart { startMs: number; endMs: number; text: string }
export interface LyricLine {
  /** Null: the line has no time (plain lyrics). */
  startMs: number | null;
  text: string;
  /** The line in timed pieces, when the source has them. Their texts joined are `text`. */
  parts?: LyricPart[];
}

const STAMP = /^\[(\d+):(\d+(?:[.:]\d+)?)\]/;
const INNER = /<(\d+):(\d+(?:\.\d+)?)>/g;
const ms = (minutes: string, seconds: string) => Math.round((Number(minutes) * 60 + Number(seconds.replace(':', '.'))) * 1000);

export function parseLrc(text: string): LyricLine[] {
  const out: LyricLine[] = [];
  let offset = 0;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let rest = raw.trimEnd();
    if (!rest) continue;
    const off = /^\[offset:\s*([+-]?\d+)\]/i.exec(rest);
    if (off) {
      offset = Number(off[1]);
      continue;
    }
    const starts: number[] = [];
    for (let m = STAMP.exec(rest); m; m = STAMP.exec(rest)) {
      starts.push(ms(m[1]!, m[2]!));
      rest = rest.slice(m[0].length);
    }
    if (!starts.length && /^\[[a-z]+:/i.test(rest)) continue;

    // Pieces timed inside the line.
    const pieces: { at: number; text: string }[] = [];
    let end: number | null = null;
    let last = 0;
    let lead = '';
    INNER.lastIndex = 0;
    for (let m = INNER.exec(rest); m; m = INNER.exec(rest)) {
      const before = rest.slice(last, m.index);
      if (pieces.length) pieces[pieces.length - 1]!.text += before;
      else lead = before;
      pieces.push({ at: ms(m[1]!, m[2]!), text: '' });
      last = m.index + m[0].length;
    }
    if (pieces.length) {
      pieces[pieces.length - 1]!.text += rest.slice(last);
      // A closing time with no text after it is where the last piece ends.
      if (!pieces[pieces.length - 1]!.text.trim()) end = pieces.pop()!.at;
      if (pieces.length) pieces[0]!.text = lead + pieces[0]!.text;
    }
    const plain = pieces.length ? pieces.map((p) => p.text).join('').trim() : rest.replace(INNER, '').trim();

    if (!starts.length) {
      out.push({ startMs: null, text: plain });
      continue;
    }
    for (const start of starts) {
      const line: LyricLine = { startMs: Math.max(0, start + offset), text: plain };
      if (pieces.length) {
        // A repeated line's pieces move with it.
        const shift = start - starts[0]! + offset;
        line.parts = pieces.map((p, i) => ({
          startMs: Math.max(0, p.at + shift),
          endMs: Math.max(0, (pieces[i + 1]?.at ?? end ?? p.at) + shift),
          text: p.text,
        }));
      }
      out.push(line);
    }
  }
  // Timed lines sort by time; a line without one in a mixed file keeps its
  // place instead of all of them piling up at the front.
  const timed = out.filter((l) => l.startMs !== null).sort((a, b) => a.startMs! - b.startMs!);
  let i = 0;
  const lines = out.map((l) => (l.startMs === null ? l : timed[i++]!));
  // A last piece with no closing time ends when the next line starts.
  lines.forEach((line, n) => {
    const tail = line.parts?.[line.parts.length - 1];
    if (tail && tail.endMs <= tail.startMs) {
      const next = lines.slice(n + 1).find((l) => l.startMs !== null && l.startMs > tail.startMs);
      tail.endMs = next ? next.startMs! : tail.startMs + 1000;
    }
  });
  return lines;
}

export const isSynced = (lines: LyricLine[]) => lines.some((l) => l.startMs !== null);

const stamp = (t: number) => {
  const clamped = Math.max(0, t);
  const seconds = ((clamped % 60_000) / 1000).toFixed(2).padStart(5, '0');
  return `${String(Math.floor(clamped / 60_000)).padStart(2, '0')}:${seconds}`;
};

/** Lines as an .lrc file. Plain lyrics come out as plain text. */
export function toLrc(lines: LyricLine[]): string {
  const synced = isSynced(lines);
  return (
    lines
      .map((l) => {
        if (!synced) return l.text;
        const body = l.parts?.length
          ? l.parts.map((p) => `<${stamp(p.startMs)}>${p.text}`).join('') + `<${stamp(l.parts[l.parts.length - 1]!.endMs)}>`
          : l.text;
        return `[${stamp(l.startMs ?? 0)}]${body}`;
      })
      .join('\n') + '\n'
  );
}
