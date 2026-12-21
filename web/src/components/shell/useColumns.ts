// The widths of the library rail and the right panel: dragged, remembered,
// and fitted to the window.
import { type PointerEvent as ReactPointerEvent, useCallback, useRef, useState } from 'react';
import { fitColumns, useWindowWidth } from '../../lib/layoutFit.ts';
import { kept } from '../../lib/store.ts';

export const RAIL_MIN = 280, RAIL_MAX = 420, RAIL_COLLAPSED = 72, RAIL_SNAP = 200;
const PANEL_MIN = 280, PANEL_MAX = 560;
const clampRail = (w: number) => (w < RAIL_SNAP ? RAIL_COLLAPSED : Math.min(RAIL_MAX, Math.max(RAIL_MIN, w)));

function drag(onMove: (dx: number) => void, onDone: () => void) {
  return (e: ReactPointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const move = (ev: PointerEvent) => onMove(ev.clientX - startX);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onDone();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
}

export function useColumns(opts: { panelOpen: boolean; mobile: boolean }) {
  const [railW, setRailW] = useState(() => { const v = kept.read('slopify.railW', 280); return v >= RAIL_COLLAPSED ? v : 280; });
  const [panelW, setPanelW] = useState(() => { const v = kept.read('slopify.panelW', 340); return v >= PANEL_MIN ? Math.min(PANEL_MAX, v) : 340; });
  const [resizing, setResizing] = useState(false);
  const winW = useWindowWidth();
  const cols = opts.mobile ? { rail: railW, panel: panelW } : fitColumns({ width: winW, railW, panelW, panel: opts.panelOpen, collapsedW: RAIL_COLLAPSED });
  // The width the rail shows at (folded when the window is narrow) is where a drag starts from.
  const shown = useRef(cols.rail);
  shown.current = cols.rail;
  const start = useRef(0);

  const onRailDown = useCallback((e: ReactPointerEvent) => {
    start.current = shown.current;
    setResizing(true);
    drag((dx) => setRailW(clampRail(start.current + dx)), () => {
      setResizing(false);
      setRailW((w) => { kept.write('slopify.railW', w); return w; });
    })(e);
  }, []);
  const onPanelDown = useCallback((e: ReactPointerEvent) => {
    start.current = panelW;
    setResizing(true);
    drag((dx) => setPanelW(Math.min(PANEL_MAX, Math.max(PANEL_MIN, start.current - dx))), () => {
      setResizing(false);
      setPanelW((w) => { kept.write('slopify.panelW', w); return w; });
    })(e);
  }, [panelW]);
  // Double-click toggles between collapsed and the default width.
  const onRailDouble = () => setRailW((w) => { const n = w <= RAIL_COLLAPSED ? 280 : RAIL_COLLAPSED; kept.write('slopify.railW', n); return n; });

  return { cols, resizing, collapsed: cols.rail <= RAIL_COLLAPSED, onRailDown, onPanelDown, onRailDouble };
}
