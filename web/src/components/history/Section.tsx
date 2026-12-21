import type { ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';
import { RANGES, range } from '../../state/history.ts';

// stats.fm's Section: sticky header (h2 + grey description) with a round-button
// toolbar on the right. The carousel toolbar comes from the child via `tools`.
export function Section({ title, description, tools, children }: { title: string; description: string; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="sf-section">
      <header className="sf-section-head">
        <div className="sf-section-titles">
          <h2>{title}</h2>
          <p className="sf-section-desc">{description}</p>
        </div>
        {tools && <div className="sf-toolbar">{tools}</div>}
      </header>
      <main>{children}</main>
    </section>
  );
}

export const ToolBtn = ({ children, onClick, disabled, label }: { children: ReactNode; onClick: () => void; disabled?: boolean; label: string }) => (
  <button className="sf-toolbtn" onClick={onClick} disabled={disabled} aria-label={label} title={label}>{children}</button>
);

/**
 * A section's description for the chosen range. stats.fm says "Your top
 * tracks from the past 4 weeks": each is a whole sentence with the range in
 * it, or one without for lifetime.
 */
export function useRangeText(): (withRange: string, bare: string) => string {
  const which = range.use();
  const suffix = (RANGES.find((r) => r[0] === which) ?? RANGES[2]!)[2];
  return (withRange, bare) => (suffix ? t(withRange, { range: t(suffix) }) : t(bare));
}
