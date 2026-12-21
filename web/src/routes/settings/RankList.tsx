// A list dragged into order by the grip at the left of each line. The line
// being dragged follows the pointer and the others step aside; letting go
// drops it where the gap is. With the keyboard, the grip takes focus and the
// up and down arrows move the line.
import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';

export interface RankItem { value: string; label: string; help?: string }

/** The list with the item at `from` put at `to`. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item as T);
  return next;
}

// 2 dots wide, 6 tall.
const Grip = () => (
  <svg viewBox="0 0 10 20" width="10" height="20" fill="currentColor" aria-hidden="true">
    {[2, 5.2, 8.4, 11.6, 14.8, 18].map((y) => <g key={y}><circle cx="2.5" cy={y} r="1.1" /><circle cx="7.5" cy={y} r="1.1" /></g>)}
  </svg>
);

interface Drag { from: number; to: number; dy: number }
// Where the lines were when the drag began.
interface Grab { pointer: number; startY: number; mids: number[]; step: number; min: number; max: number }

export function RankList({ items, onChange }: { items: RankItem[]; onChange: (values: string[]) => void }) {
  const [drag, setDragState] = useState<Drag | null>(null);
  // The pointer can move and lift between two renders: the handlers read the latest from here.
  const latest = useRef<Drag | null>(null);
  const setDrag = (next: Drag | null) => { latest.current = next; setDragState(next); };
  const rows = useRef(new Map<string, HTMLLIElement>());
  const grab = useRef<Grab | null>(null);
  const refocus = useRef<string | null>(null);
  const values = items.map((i) => i.value);

  // A line moved with the keyboard keeps its grip focused, so it can go on moving.
  useLayoutEffect(() => {
    if (!refocus.current) return;
    rows.current.get(refocus.current)?.querySelector<HTMLElement>('.rank-grip')?.focus();
    refocus.current = null;
  });

  const down = (e: React.PointerEvent<HTMLButtonElement>, from: number) => {
    if (e.button !== 0 || grab.current) return;
    const rects = values.map((v) => rows.current.get(v)?.getBoundingClientRect());
    const own = rects[from];
    const [first, last] = [rects[0], rects[rects.length - 1]];
    if (!own || !first || !last || rects.some((r) => !r)) return;
    const gap = rects.length > 1 ? rects[1]!.top - first.bottom : 0;
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = {
      pointer: e.pointerId, startY: e.clientY, mids: rects.map((r) => r!.top + r!.height / 2), step: own.height + gap,
      min: first.top - own.top, max: last.bottom - own.bottom,
    };
    setDrag({ from, to: from, dy: 0 });
  };
  const moved = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = grab.current;
    const from = latest.current?.from;
    if (!g || from === undefined || e.pointerId !== g.pointer) return;
    const dy = Math.max(g.min, Math.min(g.max, e.clientY - g.startY));
    const mid = g.mids[from]! + dy;
    // It lands after every other line whose middle it has passed.
    const to = g.mids.filter((m, i) => i !== from && m < mid).length;
    setDrag({ from, to, dy });
  };
  const end = (e: React.PointerEvent<HTMLButtonElement>, drop: boolean) => {
    const g = grab.current;
    if (!g || e.pointerId !== g.pointer) return;
    grab.current = null;
    const d = latest.current;
    if (drop && d && d.to !== d.from) onChange(move(values, d.from, d.to));
    setDrag(null);
  };
  const key = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -1;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (to < 0 || to >= values.length) return;
    refocus.current = values[i]!;
    onChange(move(values, i, to));
  };
  // The lines between where it was and where it would land step one place aside.
  const shift = (i: number) => {
    if (!drag || !grab.current) return undefined;
    if (i === drag.from) return `translateY(${drag.dy}px)`;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return `translateY(${-grab.current.step}px)`;
    if (drag.to < drag.from && i >= drag.to && i < drag.from) return `translateY(${grab.current.step}px)`;
    return undefined;
  };

  if (!items.length) return null;
  return (
    <ol className={`rank-list ${drag ? 'dragging' : ''}`}>
      {items.map((item, i) => (
        <li key={item.value} className={`rank-item ${drag?.from === i ? 'dragged' : ''}`} style={{ transform: shift(i) }}
          ref={(el) => { if (el) rows.current.set(item.value, el); else rows.current.delete(item.value); }}>
          <button type="button" className="rank-grip" title={t('Drag to reorder')}
            aria-label={t('Reorder {name}: position {n} of {total}. Arrow keys move it.', { name: item.label, n: i + 1, total: items.length })}
            onPointerDown={(e) => down(e, i)} onPointerMove={moved} onPointerUp={(e) => end(e, true)} onPointerCancel={(e) => end(e, false)}
            onKeyDown={(e) => key(e, i)}>
            <Grip />
          </button>
          <span className="rank-text"><b>{item.label}</b>{item.help && <small>{item.help}</small>}</span>
          <button type="button" className="btn-secondary rank-btn" onClick={() => onChange(values.filter((v) => v !== item.value))}>{t('Remove')}</button>
        </li>
      ))}
    </ol>
  );
}
