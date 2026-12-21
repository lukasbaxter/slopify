import type { ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';

export const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M2.47 2.47a.75.75 0 0 1 1.06 0L8 6.94l4.47-4.47a.75.75 0 1 1 1.06 1.06L9.06 8l4.47 4.47a.75.75 0 1 1-1.06 1.06L8 9.06l-4.47 4.47a.75.75 0 0 1-1.06-1.06L6.94 8 2.47 3.53a.75.75 0 0 1 0-1.06z" /></svg>
);

export interface SearchRowProps {
  image?: string | null;
  /** An artist. */
  round?: boolean;
  name: string;
  sub?: string;
  onClick?: () => void;
  /** Gives the row its ✕ (a recent search). */
  onRemove?: () => void;
  action?: ReactNode;
  className?: string;
}

// One row of the phone search list: 48pt art (round for artists), name 16,
// "Kind • detail" 13 grey. Songs are TrackRows (they carry the ⋯ menu).
export function SearchRow({ image, round, name, sub, onClick, onRemove, action = null, className = '' }: SearchRowProps) {
  return (
    <div className={`srow ${round ? 'round' : ''} ${className}`} onClick={onClick} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') onClick?.(); }}>
      {image ? <img className="srow-art" src={image} alt="" loading="lazy" /> : <div className="srow-art ph" />}
      <div className="srow-text">
        <span className="srow-name">{name}</span>
        {sub && <small className="srow-sub">{sub}</small>}
      </div>
      {action}
      {onRemove && (
        <button className="srow-x" onClick={(e) => { e.stopPropagation(); onRemove(); }} title={t('Remove')} aria-label={t('Remove')}>
          <CloseGlyph />
        </button>
      )}
    </div>
  );
}
