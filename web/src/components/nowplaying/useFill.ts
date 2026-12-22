import { type RefObject, useEffect } from 'react';
import { onEachFrame } from '../../player/clock.ts';
import { lit, type Piece, placeAll } from './karaoke.ts';
import { lineAt } from './useActiveLine.ts';
import type { Line } from './useLyrics.ts';

/**
 * Where each character of a word ends across the word's width (0..1), as it
 * is drawn. Undefined when that cannot be told (the word is broken over two
 * rows): the characters then count as equally wide.
 */
function measure(span: HTMLElement, piece: Piece): number[] | undefined {
  const node = span.firstChild;
  const chars = piece.word.chars;
  if (!chars?.length || !node || span.getClientRects().length !== 1) return undefined;
  const width = span.getBoundingClientRect().width;
  if (!(width > 0)) return undefined;
  const range = document.createRange();
  range.setStart(node, 0);
  let at = 0;
  return chars.map((c) => {
    at = Math.min(at + c.char.length, node.textContent?.length ?? 0);
    range.setEnd(node, at);
    return Math.min(1, range.getBoundingClientRect().width / width);
  });
}

interface Row { spans: HTMLElement[]; cuts: (number[] | undefined)[]; shown: number[] }

/**
 * Fills in the line being sung, on every frame: each word's `--f` (how much
 * of it is lit) is set straight on its element, so nothing re-renders. The
 * line before keeps filling until its last word is over, also when the next
 * line has been lit a moment early. Every other line is left to the style
 * sheet: lit when sung, dim when still to come.
 */
export function useFill(list: RefObject<HTMLElement | null>, lines: readonly Line[] | null, placed: readonly (Piece[] | null)[] | null) {
  useEffect(() => {
    if (!lines || !placed?.some(Boolean)) return undefined;
    const rows = new Map<number, Row>();
    const leave = (i: number) => {
      rows.get(i)?.spans.forEach((s) => s.style.removeProperty('--f'));
      rows.delete(i);
    };
    // Backing voices keep their own time, whatever line is lit: every one is filled from the clock.
    const backing = lines.flatMap((l) => (l.backing ?? []).map(placeAll));
    const backRows: (Row | undefined)[] = [];
    const fillBacking = (t: number) => {
      if (!backing.length) return;
      const els = list.current?.getElementsByClassName('lyric-backing');
      if (!els || els.length !== backing.length) return;
      backing.forEach((pieces, i) => {
        let row = backRows[i];
        if (!row || !row.spans[0]?.isConnected) {
          const spans = [...els[i]!.getElementsByClassName('kb')] as HTMLElement[];
          if (spans.length !== pieces.length) return;
          row = backRows[i] = { spans, cuts: spans.map((s, k) => measure(s, pieces[k]!)), shown: [] };
        }
        pieces.forEach((piece, k) => {
          const f = Math.round(lit(piece, t, row.cuts[k]) * 1000) / 1000;
          if (f === row.shown[k]) return;
          row.shown[k] = f;
          row.spans[k]!.style.setProperty('--f', String(f));
        });
      });
    };
    const stop = onEachFrame((t) => {
      fillBacking(t);
      const els = list.current?.getElementsByClassName('lyric-line');
      if (!els) return;
      const active = lineAt(lines, t);
      const before = lines[active - 1];
      const filling = [active, ...(before?.endMs != null && t < before.endMs ? [active - 1] : [])].filter((i) => placed[i] && els[i]);
      for (const i of rows.keys()) if (!filling.includes(i)) leave(i);
      for (const i of filling) {
        const pieces = placed[i]!;
        let row = rows.get(i);
        if (!row) {
          const spans = [...els[i]!.getElementsByClassName('kw')] as HTMLElement[];
          if (spans.length !== pieces.length) continue;
          row = { spans, cuts: spans.map((s, k) => measure(s, pieces[k]!)), shown: [] };
          rows.set(i, row);
        }
        pieces.forEach((piece, k) => {
          const f = Math.round(lit(piece, t, row.cuts[k]) * 1000) / 1000;
          if (f === row.shown[k]) return;
          row.shown[k] = f;
          row.spans[k]!.style.setProperty('--f', String(f));
        });
      }
    });
    return () => {
      stop();
      for (const i of [...rows.keys()]) leave(i);
    };
  }, [list, lines, placed]);
}
