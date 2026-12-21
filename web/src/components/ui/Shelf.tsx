import type { ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';

export interface ShelfProps {
  title: string;
  /** Gives the row its "Show all" button; the title opens the same page. */
  onSeeAll?: () => void;
  /** A row of the Home feed. */
  home?: boolean;
  children: ReactNode;
}

/** One sideways-scrolling row of cards under a heading. */
export function Shelf({ title, onSeeAll, home, children }: ShelfProps) {
  return (
    <section className={home ? 'homeshelf' : undefined}>
      <div className="shelf-head">
        <h2 onClick={onSeeAll}>{title}</h2>
        {onSeeAll && <button onClick={onSeeAll}>{t('Show all')}</button>}
      </div>
      <div className="shelf">{children}</div>
    </section>
  );
}
