// The streaming services a shared song can be looked up on.
import type { ReactNode } from 'react';
import { t } from '../../lib/i18n.ts';

const SERVICES: Record<string, { name: string; icon: ReactNode }> = {
  spotify: { name: 'Spotify', icon: <><circle cx="12" cy="12" r="11" fill="#1DB954" /><path d="M5 8.5c4.3-1.3 9.7-.8 13.5 1.4M6.2 12c3.5-1 7.6-.6 10.8 1.1M7.4 15.2c2.6-.7 5.5-.4 7.9.9" fill="none" stroke="#102417" strokeWidth="1.5" strokeLinecap="round" /></> },
  appleMusic: { name: 'Apple Music', icon: <><rect x="1" y="1" width="22" height="22" rx="6" fill="#fa243c" /><path d="M14.4 5.5v10.1a2.3 2.3 0 1 1-1.6-2.2V8.1l6-1.7v7.5a2.3 2.3 0 1 1-1.6-2.2V4.5z" fill="white" /></> },
  youtubeMusic: { name: 'YouTube Music', icon: <><circle cx="12" cy="12" r="11" fill="#ff0033" /><path d="m10 7.5 7 4.5-7 4.5z" fill="white" /></> },
  tidal: { name: 'Tidal', icon: <path d="m5 7 3 3-3 3-3-3zm7 0 3 3-3 3-3-3zm7 0 3 3-3 3-3-3zm-7 7 3 3-3 3-3-3z" fill="#111" /> },
  deezer: { name: 'Deezer', icon: <path d="M2 14h4v6H2zm5-3h4v9H7zm5-4h4v13h-4zm5-4h4v17h-4z" fill="#a238ff" /> },
  amazonMusic: { name: 'Amazon Music', icon: <><circle cx="12" cy="12" r="11" fill="#00a8e0" /><path d="M7 8h7.5a3 3 0 0 1 0 6H9a2 2 0 0 0 0 4h8" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" /><path d="m14 16 3 2-3 2" fill="none" stroke="white" strokeWidth="1.5" /></> },
};

export type Links = Record<string, { track: string; album: string }>;

/** One pill per service: a search for the song there, or for its album when an album is shared. */
export function ServiceLinks({ links, of }: { links: Links | null; of: 'track' | 'album' }) {
  return (
    <div className="share-service-links" aria-label={t('Streaming service search links')}>
      {Object.entries(links ?? {}).map(([platform, urls]) => {
        const service = SERVICES[platform];
        const name = service?.name ?? platform;
        const title = t('{service} search', { service: name });
        return (
          <a key={platform} className="share-service-link" href={urls[of]} target="_blank" rel="noopener noreferrer" title={title} aria-label={title}>
            <span className="share-service-symbol">
              <svg viewBox="0 0 24 24" aria-hidden="true">{service?.icon ?? <circle cx="12" cy="12" r="10" fill="currentColor" />}</svg>
            </span>
            <span>{name}</span>
          </a>
        );
      })}
    </div>
  );
}
