import { type DragEvent, type HTMLAttributes, useState } from 'react';

export interface Reorder {
  /** What makes row `i` draggable and a place to drop on. Nothing when the list cannot be reordered. */
  handlers: (i: number) => HTMLAttributes<HTMLDivElement>;
  /** The class that draws the line where the dragged row would land. */
  mark: (i: number) => string;
}

/** Drag-to-reorder for the rows of a list. `onMove(from, to)` is told once, on the drop. */
export function useReorder(onMove: ((from: number, to: number) => void) | undefined): Reorder {
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const done = () => { setDragging(null); setOver(null); };
  return {
    handlers: (i) => (onMove ? {
      draggable: true,
      onDragStart: () => setDragging(i),
      onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(i); },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        if (dragging != null && dragging !== i) onMove(dragging, i);
        done();
      },
      onDragEnd: done,
    } : {}),
    // The line shows where the song lands: above the row when it moves up, below when it moves down.
    mark: (i) => (over === i && dragging != null && dragging !== i ? (dragging < i ? 'dropafter' : 'dropbefore') : ''),
  };
}
