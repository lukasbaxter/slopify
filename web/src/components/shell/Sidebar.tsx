// Left rail: Home and Search, then "Your Library". On a phone the same
// component is the Your Library tab, with filter chips, a sort row and a
// search of its own (the stylesheet shows them only there).
import { type MouseEvent, useEffect, useState } from 'react';
import { N_, t } from '../../lib/i18n.ts';
import { navigate, to, useLocation } from '../../lib/router.ts';
import { loadLikedCount } from '../../state/library.ts';
import { isMobile } from '../../state/ui.ts';
import { CreateMenu, NameSheet, type Naming } from './CreateMenu.tsx';
import { LibraryList } from './LibraryList.tsx';
import { Icon } from './libraryIcons.tsx';
import { FolderPhotoInput } from './libraryMenu.tsx';
import type { LibraryKind } from './useLibraryLayout.ts';

const CHIPS: [LibraryKind, string][] = [['playlist', N_('Playlists')], ['album', N_('Albums')], ['artist', N_('Artists')]];

export function Sidebar() {
  const mobile = isMobile.use();
  const view = useLocation().path === '/search' ? 'search' : 'home';
  const [filter, setFilter] = useState<LibraryKind | null>(null);
  // Phone: the magnifier in the header opens "Find in Your Library"; the
  // grid / list toggle at the right of the sort row.
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(false);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [createAt, setCreateAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => { void loadLikedCount().catch(() => {}); }, []);

  const openCreate = (e: MouseEvent<HTMLElement>) => {
    // A name being typed in the list: "+" again puts it away.
    if (naming && !mobile) { setNaming(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setCreateAt({ x: r.left, y: r.bottom + 4 });
  };
  const endSearch = () => { setSearching(false); setQuery(''); };

  return (
    <aside className="sidebar">
      <FolderPhotoInput />
      <nav className="nav">
        <button className={`navitem ${view === 'home' ? 'on' : ''}`} onClick={() => navigate(to.home())}>
          <Icon name="home" /><span>{t('Home')}</span>
        </button>
        <button className={`navitem ${view === 'search' ? 'on' : ''}`} onClick={() => navigate(to.search())}>
          <Icon name="search" /><span>{t('Search')}</span>
        </button>
      </nav>

      <div className="libpanel">
        <div className="libhead">
          <span className="libhead-title" style={{ display: 'flex', alignItems: 'center', gap: 12 }} title={t('Your Library')}>
            <Icon name="library" /> <span className="libhead-label">{t('Your Library')}</span>
          </span>
          <span className="libhead-actions">
            {mobile && (
              <button className={`icon-btn ${searching ? 'on' : ''}`} onClick={() => { setSearching((v) => !v); setQuery(''); }} title={t('Find in Your Library')} aria-label={t('Find in Your Library')}>
                <Icon name="search" size={24} />
              </button>
            )}
            <button className="icon-btn" onClick={openCreate} title={t('Create playlist')} aria-label={t('Create playlist')}>
              <Icon name="plus" size={mobile ? 24 : 18} />
            </button>
          </span>
        </div>

        <div className="libchips">
          {filter && <button className="pill x" onClick={() => setFilter(null)} aria-label={t('Clear filter')}>×</button>}
          {CHIPS.map(([k, label]) => (!filter || filter === k) && (
            <button key={k} className={`pill ${filter === k ? 'on' : ''}`} onClick={() => setFilter(filter === k ? null : k)}>{t(label)}</button>
          ))}
        </div>
        {searching && mobile ? (
          <div className="libsearch">
            <Icon name="search" size={20} />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Find in Your Library')} spellCheck="false"
              onKeyDown={(e) => e.key === 'Escape' && endSearch()} />
            <button type="button" onClick={endSearch}>{t('Cancel')}</button>
          </div>
        ) : (
          <div className="libsort">
            <span><Icon name="sort" size={16} /> {t('Recents')}</span>
            <button className="libview" onClick={() => setGrid((v) => !v)} title={grid ? t('List view') : t('Grid view')} aria-label={grid ? t('List view') : t('Grid view')}>
              <Icon name={grid ? 'list' : 'grid'} size={20} />
            </button>
          </div>
        )}
        <LibraryList view={{ filter, query, grid }} naming={naming} onNaming={setNaming} onCreate={openCreate} />
      </div>
      {createAt && <CreateMenu at={createAt} onClose={() => setCreateAt(null)} onPick={setNaming} />}
      {naming && mobile && <NameSheet naming={naming} onClose={() => setNaming(null)} />}
    </aside>
  );
}
