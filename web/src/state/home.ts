// What Home shows, kept between visits: the page paints from the last answer
// and asks again behind it. All of it is the account's real history (play
// counts and when things were last played), nothing sampled from the library.
import { call, routes, type Answer } from '../api/client.ts';
import { createStore } from '../lib/store.ts';
import { onChange } from './session.ts';

type HomeAnswer = Answer<typeof routes.home>;
export type Mix = Answer<typeof routes.stations>[number];
export type TopYear = Answer<typeof routes.topSongsYears>[number];
export type AlbumSummary = HomeAnswer['newestAlbums'][number];
export type ArtistSummary = Answer<typeof routes.artists>['items'][number];
export interface ArtistRef { id: string; name: string }

export interface HomeData {
  recents: HomeAnswer['recents'];
  topTracks: HomeAnswer['topTracks'];
  /** Whoever was played last, newest first. */
  recentArtists: ArtistRef[];
  dailyMixes: Mix[];
  topMixes: Mix[];
  topYears: TopYear[];
}
export const home = createStore<HomeData>({ recents: [], topTracks: [], recentArtists: [], dailyMixes: [], topMixes: [], topYears: [] });

/** The library's albums and artists, for the "Show all" grids and to fill a new account's Home. */
export const catalog = createStore<{ albums: AlbumSummary[]; artists: ArtistSummary[]; loaded: boolean }>({ albums: [], artists: [], loaded: false });

/** Artist id -> picture id, for the artists that arrive as a name only (a song's credits). */
export const artistArt = createStore<Readonly<Record<string, string | null>>>({});

/** The whole ranking, most played first: Show all lists it, Home's shelf the first 16. */
export function rankTopArtists(top: HomeData['topTracks']): ArtistRef[] {
  const score = new Map<string, ArtistRef & { n: number }>();
  for (const { plays, track } of top) {
    for (const a of track.artists) score.set(a.id, { id: a.id, name: a.name, n: (score.get(a.id)?.n ?? 0) + 1 + plays });
  }
  return [...score.values()].sort((a, b) => b.n - a.n).map(({ id, name }) => ({ id, name }));
}

function lastPlayedArtists(plays: Answer<typeof routes.history>): ArtistRef[] {
  const seen = new Map<string, ArtistRef>();
  for (const { track } of plays) for (const a of track.artists) if (!seen.has(a.id)) seen.set(a.id, a);
  return [...seen.values()].slice(0, 16);
}

const part = <K extends keyof HomeData>(key: K) => (value: HomeData[K]) => home.set((h) => ({ ...h, [key]: value }));
const quiet = () => {};

let catalogAsked: Promise<void> | null = null;
/** Asked once; again only when the library itself changes. */
export function loadCatalog(again = false): Promise<void> {
  if (catalogAsked && !again) return catalogAsked;
  catalogAsked = Promise.all([call(routes.albums, { query: { limit: 500 } }), call(routes.artists, { query: { limit: 500 } })])
    .then(([albums, artists]) => {
      catalog.set({ albums: albums.items, artists: artists.items, loaded: true });
      artistArt.set((m) => ({ ...m, ...Object.fromEntries(artists.items.map((a) => [a.id, a.art])) }));
    })
    .catch(() => { catalogAsked = null; });
  return catalogAsked;
}
onChange('library', () => { if (catalogAsked) void loadCatalog(true); });

// The shelves' artists come out of songs' credits, which carry no picture.
// The catalogue knows most; the few it does not list are asked for one by one, once.
const artAsked = new Set<string>();
async function findArt(artists: ArtistRef[]) {
  await loadCatalog();
  for (const { id } of artists) {
    if (id in artistArt.get() || artAsked.has(id)) continue;
    artAsked.add(id);
    call(routes.artist, { params: { id } }).then((a) => artistArt.set((m) => ({ ...m, [id]: a.art }))).catch(() => { artAsked.delete(id); });
  }
}

let shown = false;
export function loadHome() {
  shown = true;
  again.at = Date.now();
  // A mix lasts the listener's own day.
  const query = { tzOffset: new Date().getTimezoneOffset() };
  call(routes.home).then((h) => {
    home.set((before) => ({ ...before, recents: h.recents, topTracks: h.topTracks }));
    void findArt(rankTopArtists(h.topTracks).slice(0, 16));
  }).catch(quiet);
  call(routes.history, { query: { limit: 200 } }).then((plays) => {
    const artists = lastPlayedArtists(plays);
    part('recentArtists')(artists);
    void findArt(artists);
  }).catch(quiet);
  call(routes.stations, { query }).then(part('dailyMixes')).catch(quiet);
  call(routes.topMixes, { query }).then(part('topMixes')).catch(quiet);
  call(routes.topSongsYears, { query }).then(part('topYears')).catch(quiet);
  void loadCatalog();
}

// Load again, at most once every 5 s however many reasons arrive: a play is
// announced to every open window, and each window asking at once would have
// the whole server waiting behind them.
const again: { at: number; timer: ReturnType<typeof setTimeout> | undefined; missed: boolean } = { at: 0, timer: undefined, missed: false };
export function refreshHome() {
  if (!shown) return;
  // Only the window in front asks; one behind asks when it is looked at again.
  if (document.visibilityState !== 'visible') { again.missed = true; return; }
  if (again.timer) return;
  again.timer = setTimeout(() => { again.timer = undefined; loadHome(); }, Math.max(0, again.at + 5000 - Date.now()));
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && again.missed) { again.missed = false; refreshHome(); }
});
// A song that has played is in the play log: the shortcuts (what was picked
// last) are asked for again, so the pick shows without a reload.
onChange('plays', refreshHome);
// A playlist renamed or given a new cover is on the Home page too.
onChange('playlists', refreshHome);
