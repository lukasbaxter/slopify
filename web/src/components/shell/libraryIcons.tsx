// The library rail's glyphs, as they were drawn.
import type { CSSProperties } from 'react';
import { t } from '../../lib/i18n.ts';

const ICONS = {
  home: 'M12 3 3 10v11h6v-6h6v6h6V10z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2',
  library: 'M4 4v16M9 4v16M14 5l5 15',
  plus: 'M12 5v14M5 12h14',
  // Phone Library tab: sort arrows, grid / list view toggle.
  sort: 'M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list: 'M4 6h16M4 12h16M4 18h16',
  // Folders: shut, and open (its things showing under it).
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z',
  folderOpen: 'M3 18.5V6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.2h7.8A1.5 1.5 0 0 1 20 8.7V10M3 18.5 5.6 11a1.5 1.5 0 0 1 1.4-1h13.4a1 1 0 0 1 .95 1.3L19 18.9a1.5 1.5 0 0 1-1.4 1.1H4.5A1.5 1.5 0 0 1 3 18.5z',
};

export function Icon({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

// The green thumbtack, shown before the subtitle of pinned entries.
export const Pin = () => (
  <svg className="libpin" viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-label={t('Pinned')}>
    <path d="M8.822.797a2.72 2.72 0 0 1 3.847 0l2.534 2.533a2.72 2.72 0 0 1 0 3.848l-3.678 3.678-1.337 4.988-4.486-4.486L1.28 15.78a.75.75 0 0 1-1.06-1.06l4.422-4.422L.156 5.812l4.987-1.337L8.822.797z" />
  </svg>
);

export function LikedCover({ className = '', heart = 45 }: { className?: string; heart?: number }) {
  return (
    <div className={`liked-art ${className}`} style={{ '--heart': `${heart}%` } as CSSProperties}>
      <svg viewBox="0 0 16 16" fill="#fff" aria-hidden="true">
        <path d="M15.724 4.22A4.313 4.313 0 0 0 12.192.814a4.269 4.269 0 0 0-3.622 1.13.837.837 0 0 1-1.14 0 4.272 4.272 0 0 0-6.21 5.855l5.916 7.05a1.128 1.128 0 0 0 1.727 0l5.916-7.05a4.228 4.228 0 0 0 .945-3.577z" />
      </svg>
    </div>
  );
}

const menuIcon = (d: string) => <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d={d} /></svg>;
/** The icons of the rail's menus. */
export const MI = {
  trash: menuIcon('M5.25 3v-.917C5.25.958 6.271 0 7.5 0h1c1.229 0 2.25.958 2.25 2.083V3h4.25v1.5h-1.028l-.86 10.28A1.5 1.5 0 0 1 11.617 16H4.383a1.5 1.5 0 0 1-1.495-1.22L2.028 4.5H1V3h4.25zm1.5-.917V3h2.5v-.917c0-.283-.278-.583-.75-.583h-1c-.472 0-.75.3-.75.583zM3.533 4.5l.848 10h7.238l.848-10H3.533z'),
  edit: menuIcon('M11.838.714a2.438 2.438 0 0 1 3.448 3.448l-9.841 9.841c-.358.358-.79.633-1.267.804L.5 15.5l.693-3.678c.17-.477.446-.909.804-1.267L11.838.714zm2.387 1.06a.938.938 0 0 0-1.327 0l-9.84 9.84a1.6 1.6 0 0 0-.377.594l-.263 1.393 1.393-.263a1.6 1.6 0 0 0 .594-.377l9.84-9.84a.938.938 0 0 0 0-1.327z'),
  playlist: menuIcon('M15 15H1v-1.5h14V15zm0-4.5H1V9h14v1.5zm-14-7A2.5 2.5 0 0 1 3.5 1h9a2.5 2.5 0 0 1 0 5h-9A2.5 2.5 0 0 1 1 3.5zm2.5-1a1 1 0 0 0 0 2h9a1 1 0 1 0 0-2h-9z'),
  photo: menuIcon('M1 3.5A1.5 1.5 0 0 1 2.5 2h11A1.5 1.5 0 0 1 15 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12.5v-9zm1.5 0v6.3l2.6-2.6 3 3 2.1-2.1 3.3 3.3V3.5h-11zM5.5 5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z'),
};
