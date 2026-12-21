import { useEffect, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { RANGES, range } from '../../state/history.ts';
import { isMobile } from '../../state/ui.ts';
import { I } from './icons.tsx';

// Headless-UI style listbox: `relative mt-1 w-72`, button `rounded-lg bg-foreground py-2 pl-3 pr-10 shadow-md`.
function RangeListbox() {
  const value = range.use();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const cur = RANGES.find((r) => r[0] === value) ?? RANGES[2]!;
  return (
    <div className="sf-listbox" ref={ref}>
      <button className="sf-listbox-btn" onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" aria-expanded={open}>
        <span className="sf-truncate">{t(cur[1])}</span>
        <span className="sf-listbox-chev">{I.updown}</span>
      </button>
      {open && (
        <ul className="sf-listbox-opts" role="listbox">
          {RANGES.map(([k, label]) => (
            <li key={k} role="option" aria-selected={k === value} className={`sf-listbox-opt ${k === value ? 'selected' : ''}`} onClick={() => { range.set(k); setOpen(false); }}>
              {k === value && <span className="sf-listbox-check">{I.check}</span>}
              <span className="sf-truncate">{t(label)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RangePicker() {
  const phone = isMobile.use();
  const value = range.use();
  if (phone) {
    // Phone: the range as Spotify-style chips instead of a listbox.
    return (
      <div className="sf-range-chips">
        {RANGES.map(([k, label]) => <button key={k} className={`pill ${k === value ? 'on' : ''}`} onClick={() => range.set(k)}>{t(label)}</button>)}
      </div>
    );
  }
  return <div className="sf-listbox-wrap"><RangeListbox /></div>;
}
