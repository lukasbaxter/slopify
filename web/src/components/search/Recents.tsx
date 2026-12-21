import { artUrl } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { type RecentSearch, clearSearches, forgetSearch, recentKey, recentSearches, rememberSearch } from '../../state/search.ts';
import { isMobile } from '../../state/ui.ts';
import { Card } from '../ui/Card.tsx';
import { kindLabel, openEntry, playEntry } from './hits.ts';
import { CloseGlyph, SearchRow } from './SearchRow.tsx';

// A tapped recent search: reopen the artist / album / playlist; a song
// opens its album (the play button on its card still replays it).
function reopen(x: RecentSearch) {
  openEntry(x);
  rememberSearch(x);
}

/** Recent searches: rows on a phone, cards on a desktop. Nothing when there are none. */
export function Recents() {
  const recents = recentSearches.use();
  const phone = isMobile.use();
  if (!recents.length) return null;
  if (phone) {
    return (
      <section className="recentlist">
        <div className="shelf-head"><h2>{t('Recent searches')}</h2></div>
        {recents.map((x) => (
          <SearchRow key={recentKey(x)} name={x.name} sub={x.sub || kindLabel(x.kind)} round={x.kind === 'Artist'}
            image={artUrl(x.art, 160)}
            onClick={() => reopen(x)} onRemove={() => forgetSearch(x)} />
        ))}
        <button className="pill clear-recents" onClick={clearSearches}>{t('Clear recent searches')}</button>
      </section>
    );
  }
  return (
    <section>
      <div className="shelf-head"><h2>{t('Recent searches')}</h2><button onClick={clearSearches}>{t('Clear recent searches')}</button></div>
      <div className="grid recents">
        {recents.map((x) => (
          <div key={recentKey(x)} className="recentcard">
            <Card title={x.name} subtitle={x.sub || kindLabel(x.kind)} round={x.kind === 'Artist'}
              image={artUrl(x.art, 320)} onOpen={() => reopen(x)} onPlay={() => playEntry(x)} />
            <button className="recent-x" onClick={() => forgetSearch(x)} title={t('Remove')} aria-label={t('Remove')}><CloseGlyph /></button>
          </div>
        ))}
      </div>
    </section>
  );
}
