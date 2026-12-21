import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { I } from './icons.tsx';
import { ToolBtn } from './Section.tsx';

// The carousel: an overflow-hidden viewport, a w-max single-row grid moved
// with translateX by whole items (160 + 16px), 300ms ease-in-out. Grid mode
// wraps every item instead. On touch screens the row also scrolls natively.
// Gives the toolbar and the body apart, because the toolbar sits in the section's header.
export function useCarousel<T>({ items, itemHeight, render, empty }: { items: readonly T[]; itemHeight: number; render: (item: T, i: number) => ReactNode; empty?: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState(4);
  const [grid, setGrid] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return undefined;
    const measure = () => setPerPage(Math.max(1, Math.floor(el.clientWidth / 176)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length, grid]);
  useEffect(() => { setPage(0); }, [items]);
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  const tools = (
    <>
      <ToolBtn label={grid ? t('Show as carousel') : t('Show as grid')} onClick={() => setGrid((v) => !v)}><span className={grid ? 'on' : ''}>{I.grid}</span></ToolBtn>
      {!grid && <ToolBtn label={t('Go to previous slide')} disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}><span className={page === 0 ? '' : 'on'}>{I.prev}</span></ToolBtn>}
      {!grid && <ToolBtn label={t('Go to next slide')} disabled={page >= pages - 1} onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}><span className={page >= pages - 1 ? '' : 'on'}>{I.next}</span></ToolBtn>}
    </>
  );
  const body = !items.length ? (
    <div className="sf-empty"><p>{empty || t('Not enough data to complete this list')}</p></div>
  ) : grid ? (
    <ul className="sf-carousel-grid">{items.map((it, i) => <li key={i}>{render(it, i)}</li>)}</ul>
  ) : (
    <div className="sf-carousel" ref={viewport}>
      <ul className="sf-carousel-row" style={{ transform: `translateX(-${page * perPage * 176}px)` }}>
        {items.map((it, i) => <li key={i} style={{ height: itemHeight }}>{render(it, i)}</li>)}
      </ul>
    </div>
  );
  return { tools, body };
}
