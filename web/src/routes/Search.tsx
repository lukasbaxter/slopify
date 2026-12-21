import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { GenreTiles, MadeRow, StartTiles } from '../components/search/Browse.tsx';
import { actionsFor } from '../components/search/hits.ts';
import { Recents } from '../components/search/Recents.tsx';
import { DesktopResults, PhoneResults, SEARCH_TYPES, type SearchType } from '../components/search/Results.tsx';
import { useSearch } from '../components/search/useSearch.ts';
import { t } from '../lib/i18n.ts';
import { navigate, to, useLocation } from '../lib/router.ts';
import { isMobile } from '../state/ui.ts';

export function Search() {
  // What is typed lives in the address; it replaces the entry it is on, so
  // the back button is not filled with keystrokes.
  const query = useLocation().query.get('q') ?? '';
  const setQuery = (q: string) => navigate(to.search(q), { replace: true });
  const typed = Boolean(query.trim());
  const phone = isMobile.use();
  const { results: r, error } = useSearch(query);
  const [type, setType] = useState<SearchType>('All');
  const act = useMemo(() => actionsFor(query), [query]);

  // Phone search: tapping the field enters Spotify's focus mode (Cancel at the
  // right, browse tiles hidden, recent searches shown) until Cancel or leaving
  // the tab. Blur alone does not end it: taps on the recents would be lost.
  const [focused, setFocused] = useState(false);
  const focusMode = phone && (focused || typed);

  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const tag = (e.target as Element | null)?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keyboard navigation: -1 = nothing, 0 = Top result, 1.. = songs.
  const [hi, setHi] = useState(-1);
  useEffect(() => { setHi(-1); }, [r]);
  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { setQuery(''); return; }
    if (!r) return;
    const top = r.top;
    const n = (top ? 1 : 0) + Math.min(r.tracks.length, 4);
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(n - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(-1, h - 1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const song = r.tracks[hi <= 0 ? 0 : hi - (top ? 1 : 0)];
      if (hi <= 0 && top) act.open(top);
      else if (song) act.open({ kind: 'Song', item: song });
    }
  };

  const typeChips = r && (
    <div className="searchtypes">
      {SEARCH_TYPES.map((ty) => (
        <button key={ty} className={`pill ${type === ty ? 'on' : ''}`} onClick={(e) => { setType(ty); e.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' }); }}>{t(ty)}</button>
      ))}
    </div>
  );
  const nothing = r && !r.tracks.length && !r.albums.length && !r.artists.length && !r.playlists.length;

  return (
    <div className="content">
      <div className="contentbar">
        <input ref={inputRef} className="search" autoFocus={!phone} placeholder={phone ? t('What do you want to listen to?') : t('What do you want to play?')}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey} spellCheck="false"
          onFocus={() => setFocused(true)} />
        {phone && focusMode && (
          <button className="search-cancel" onClick={() => { setQuery(''); setFocused(false); inputRef.current?.blur(); }}>{t('Cancel')}</button>
        )}
        {/* On the phone the filter chips stick with the bar. */}
        {phone && typeChips}
      </div>
      {!phone && typeChips}
      <div className="pad">
        {error && <div className="banner error">{error}</div>}
        {/* Phone: recents only in focus mode; the browse page is field + tiles. */}
        {!typed && (!phone || focusMode) && <Recents />}
        {!typed && phone && !focusMode && (
          <section className="startbrowse">
            <div className="shelf-head"><h2>{t('Start browsing')}</h2></div>
            <div className="tilegrid"><StartTiles /></div>
          </section>
        )}
        {!typed && !focusMode && <MadeRow />}
        {!typed && !focusMode && (
          <section className="browseall">
            <div className="shelf-head"><h2>{t('Browse all')}</h2></div>
            <div className="tilegrid">
              {!phone && <StartTiles />}
              <GenreTiles />
            </div>
          </section>
        )}

        {r && phone && <PhoneResults r={r} type={type} act={act} query={query} />}
        {r && !phone && <DesktopResults r={r} type={type} act={act} hi={hi} />}
        {r && !phone && nothing && (
          <div className="banner">{t('No results found for “{query}”. Check the spelling, or try a different search.', { query })}</div>
        )}
      </div>
    </div>
  );
}
