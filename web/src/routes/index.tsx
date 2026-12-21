// Which page an address shows.
import type { ReactElement } from 'react';
import { t } from '../lib/i18n.ts';
import { matchPath, useLocation } from '../lib/router.ts';
import { Album } from './Album.tsx';
import { Artist } from './Artist.tsx';
import { Dashboard } from './Dashboard.tsx';
import { Genre } from './Genre.tsx';
import { History } from './History.tsx';
import { Home } from './Home.tsx';
import { Liked } from './Liked.tsx';
import { Mix, TopSongs } from './Mix.tsx';
import { Playlist } from './Playlist.tsx';
import { Profile } from './Profile.tsx';
import { QuickConnect } from './QuickConnect.tsx';
import { Radio, type RadioKind } from './Radio.tsx';
import { Search } from './Search.tsx';
import { AllAlbums, AllArtists, TopArtists } from './SeeAll.tsx';
import { Settings } from './Settings.tsx';

type PageOf = (params: Record<string, string>) => ReactElement;
const pages: [pattern: string, page: PageOf][] = [
  ['/', () => <Home />],
  ['/albums', () => <AllAlbums />],
  ['/artists', () => <AllArtists />],
  ['/artists/top', () => <TopArtists />],
  ['/artist/:id', ({ id = '' }) => <Artist id={id} />],
  ['/search', () => <Search />],
  ['/genre/:name', ({ name = '' }) => <Genre name={name} />],
  ['/history', () => <History />],
  ['/album/:id', ({ id = '' }) => <Album id={id} />],
  ['/playlist/:id', ({ id = '' }) => <Playlist id={id} />],
  ['/liked', () => <Liked />],
  ['/mix/:id', ({ id = '' }) => <Mix id={id} />],
  ['/top-songs/:year', ({ year }) => <TopSongs year={Number(year)} />],
  ['/radio/:kind/:id', ({ kind, id = '' }) => <Radio kind={kind as RadioKind} id={id} />],
  ['/profile', () => <Profile />],
  ['/settings', () => <Settings />],
  ['/settings/:section', ({ section }) => <Settings section={section} />],
  ['/dashboard', () => <Dashboard />],
  ['/dashboard/:tab', ({ tab }) => <Dashboard tab={tab} />],
  ['/quick-connect', () => <QuickConnect />],
];

export function Page() {
  const { path } = useLocation();
  for (const [pattern, page] of pages) {
    const params = matchPath(pattern, path);
    if (params) return page(params);
  }
  return (
    <div className="content">
      <div className="empty">{t('Nothing here.')}</div>
    </div>
  );
}
