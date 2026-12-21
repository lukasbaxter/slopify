import { useState } from 'react';
import type { ImgHTMLAttributes, ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';

export const PlayGlyph = ({ size = 20 }: { size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor">
    <path d="M3 1.713a.7.7 0 0 1 1.05-.607l10.89 6.288a.7.7 0 0 1 0 1.212L4.05 14.894A.7.7 0 0 1 3 14.288V1.713z" />
  </svg>
);

// Cover art that fades in once it has loaded (no pop). A cached image can be
// complete before onLoad is wired, so the ref checks too.
export function FadeImg({ className = '', ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const [ok, setOk] = useState(false);
  return (
    <img {...props} className={`fade ${className} ${ok ? 'loaded' : ''}`.trim()} alt="" loading="lazy"
      ref={(el) => { if (el?.complete && el.naturalWidth && !ok) setOk(true); }} onLoad={() => setOk(true)} />
  );
}

/** The round green button on a cover. A click on it does not open the card under it. */
export function CardPlay({ onPlay, className = 'card-play' }: { onPlay?: () => void; className?: string }) {
  return (
    <button className={className} onClick={(e) => { e.stopPropagation(); onPlay?.(); }} title={t('Play')}>
      <PlayGlyph />
    </button>
  );
}

export interface CardProps {
  title: ReactNode;
  subtitle?: ReactNode;
  image?: string | null;
  /** An artist. Artists are circles everywhere. */
  round?: boolean;
  /** The picture fades in when it has loaded (the shelves on Home). */
  fade?: boolean;
  onOpen?: () => void;
  /** Without it the card has no play button. */
  onPlay?: () => void;
}

export function Card({ title, subtitle, image, round, fade, onOpen, onPlay }: CardProps) {
  return (
    <div className={`card ${round ? 'round' : ''}`} onClick={onOpen} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen?.(); }}>
      <div className="card-art">
        {!image ? <div className="ph" /> : fade ? <FadeImg src={image} /> : <img src={image} alt="" loading="lazy" />}
        {onPlay && <CardPlay onPlay={onPlay} />}
      </div>
      <div className="card-title">{title}</div>
      {subtitle && <div className="card-sub">{subtitle}</div>}
    </div>
  );
}
