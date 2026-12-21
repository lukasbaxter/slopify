import { t } from '../../lib/i18n.ts';
import { navigate, to } from '../../lib/router.ts';

// "All / Music / Artists" stays put on every main-pane page, like Spotify's
// home filter chips; the highlighted one says where you are.
export function FilterPills({ where }: { where: 'all' | 'albums' | 'artists' | 'topArtists' }) {
  return (
    <div className="pills">
      <button className={`pill ${where === 'all' ? 'on' : ''}`} onClick={() => navigate(to.home())}>{t('All')}</button>
      <button className={`pill ${where === 'albums' ? 'on' : ''}`} onClick={() => navigate(to.albums())}>{t('Music')}</button>
      <button className={`pill ${where === 'artists' ? 'on' : ''}`} onClick={() => navigate(to.artists())}>{t('Artists')}</button>
    </div>
  );
}
