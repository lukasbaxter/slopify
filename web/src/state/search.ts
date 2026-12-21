// What the search page keeps between visits: the recent searches of this
// browser, the genre tiles under "Browse all" and the Made For You row.
import { call, routes, type Answer } from '../api/client.ts';
import { createStore, kept } from '../lib/store.ts';
import { me } from './auth.ts';
import { onChange } from './session.ts';

// --- recent searches --------------------------------------------------------
// A recent search is the thing that was opened or played from a result list
// (artist / album / song / playlist), never the typed text. Spotify lists
// those too.

export type HitKind = 'Artist' | 'Album' | 'Song' | 'Playlist';
export interface RecentSearch {
  /** What was typed when it was picked. */
  q: string;
  kind: HitKind;
  id: string;
  /** Picture id. */
  art: string | null;
  /** A song opens its album. */
  albumId: string | null;
  name: string;
  /** The "Kind • detail" line. */
  sub: string;
}

const RECENT_KEY = 'slopify.recentSearches';
const MAX_RECENT = 10;

function readRecent(): RecentSearch[] {
  const had = kept.read<unknown>(RECENT_KEY, []);
  if (!Array.isArray(had)) return [];
  return had.filter((x): x is RecentSearch => !!x && typeof x === 'object' && typeof (x as RecentSearch).id === 'string' && typeof (x as RecentSearch).kind === 'string');
}

export const recentSearches = createStore<RecentSearch[]>(readRecent());
export const recentKey = (x: Pick<RecentSearch, 'kind' | 'id'>) => `${x.kind}:${x.id}`;

function keep(list: RecentSearch[]) {
  recentSearches.set(list);
  kept.write(RECENT_KEY, list);
}

/** Puts it first; one entry per thing. */
export function rememberSearch(entry: RecentSearch) {
  const key = recentKey(entry);
  keep([entry, ...recentSearches.get().filter((x) => recentKey(x) !== key)].slice(0, MAX_RECENT));
}
export const forgetSearch = (entry: RecentSearch) => keep(recentSearches.get().filter((x) => recentKey(x) !== recentKey(entry)));
export const clearSearches = () => keep([]);
// Another account's searches are not this one's: signing out forgets them.
let signedIn = !!me.get();
me.subscribe(() => {
  if (signedIn && me.get() === null) { clearSearches(); made.set([]); }
  signedIn = !!me.get();
});

// --- browse all -------------------------------------------------------------

export type Genre = Answer<typeof routes.genres>[number];
const GENRES_KEY = 'slopify.genres';
const TILE_COLORS = ['#e13300', '#1e3264', '#8d67ab', '#e8115b', '#148a08', '#0d73ec', '#7d4b32', '#ba5d07', '#477d95', '#503750', '#27856a', '#d84000', '#e1118c', '#a56752', '#4b7d9b', '#e61e32'];

const keptGenres = kept.read<unknown>(GENRES_KEY, []);
export const genres = createStore<Genre[]>(Array.isArray(keptGenres) ? (keptGenres as Genre[]) : []);

let genresAsked = false;
export async function loadGenres() {
  genresAsked = true;
  const list = await call(routes.genres);
  genres.set(list);
  kept.write(GENRES_KEY, list);
}
onChange('library', () => { if (genresAsked) void loadGenres().catch(() => {}); });

/** A genre's tile colour, the same on its tile and on its page. Null for a genre the list does not have. */
export function genreColor(list: readonly Genre[], name: string): string | null {
  const i = list.findIndex((g) => g.name === name);
  return i < 0 ? null : TILE_COLORS[i % TILE_COLORS.length]!;
}

// --- made for you -----------------------------------------------------------

export type MadeMix = Answer<typeof routes.made>[number];
/** The listener's themed playlists, for the search page's Made For You row. */
export const made = createStore<MadeMix[]>([]);
export async function loadMade() {
  // A mix lasts the listener's own day.
  made.set(await call(routes.made, { query: { tzOffset: new Date().getTimezoneOffset() } }));
}
