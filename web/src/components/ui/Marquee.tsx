import { type CSSProperties, type Ref, useEffect, useRef, useState } from 'react';

/**
 * A single line that marquee-scrolls when its text overflows (Spotify's
 * long-title treatment): measured once per text/width change, then a pure
 * CSS animation with a 2s pause at each end and a fade at the right edge.
 */
export function Marquee({ text, className = '', as = 'div' }: { text: string; className?: string; as?: 'div' | 'span' | 'h1' | 'h2' | 'p' }) {
  const box = useRef<HTMLElement>(null), inner = useRef<HTMLSpanElement>(null);
  const [dist, setDist] = useState(0);
  useEffect(() => {
    const b = box.current, i = inner.current; if (!b || !i) return undefined;
    const measure = () => setDist(Math.max(0, i.scrollWidth - b.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    return () => ro.disconnect();
  }, [text]);
  const dur = 4 + dist / 30; // 30px/s plus the two pauses
  // Every tag this takes holds a ref the same way; 'div' stands in for them to the compiler.
  const Tag = as as 'div';
  return (
    <Tag ref={box as Ref<HTMLDivElement>} className={`${className} marquee ${dist > 0 ? 'overflow' : ''}`} style={dist > 0 ? { '--marquee-dist': `-${dist + 24}px`, '--marquee-dur': `${dur}s` } as CSSProperties : undefined}>
      <span ref={inner} className="marquee-inner">{text}</span>
    </Tag>
  );
}
