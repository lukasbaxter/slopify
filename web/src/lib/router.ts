// Pages have real addresses: /album/<id>, /artist/<id>, /search?q=...
// The browser's own history does back and forward; this only remembers how
// far along it we are, so the arrows know whether they have anywhere to go.
import { createStore } from './store.ts';

export interface Location { path: string; query: URLSearchParams; index: number; max: number }

const read = (): Location => {
  const st = (window.history.state ?? {}) as { index?: number };
  const index = st.index ?? 0;
  return { path: window.location.pathname, query: new URLSearchParams(window.location.search), index, max: Math.max(index, maxSeen) };
};
let maxSeen = 0;
export const location = createStore<Location>(read());

function moved() {
  const now = read();
  maxSeen = now.max;
  location.set(now);
}
window.addEventListener('popstate', moved);

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (to === window.location.pathname + window.location.search && !opts.replace) return;
  const index = location.get().index;
  if (opts.replace) window.history.replaceState({ index }, '', to);
  else {
    // Going somewhere new drops what was ahead.
    maxSeen = index + 1;
    window.history.pushState({ index: index + 1 }, '', to);
  }
  moved();
}
export const goBack = () => window.history.back();
export const goForward = () => window.history.forward();

/** "/album/:id" against "/album/abc" gives { id: 'abc' }; null when it is another page. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const [want, have] = [pattern.split('/'), path.replace(/\/+$/, '').split('/')];
  if (want.length !== have.length && !(pattern === '/' && path === '/')) return null;
  const out: Record<string, string> = {};
  for (const [i, part] of want.entries()) {
    const got = have[i] ?? '';
    if (part.startsWith(':')) out[part.slice(1)] = decodeURIComponent(got);
    else if (part !== got) return null;
  }
  return out;
}

export const useLocation = () => location.use();
/** Where each kind of thing lives. */
export const to = {
  home: () => '/',
  search: (q = '') => (q ? `/search?q=${encodeURIComponent(q)}` : '/search'),
  album: (id: string) => `/album/${id}`,
  artist: (id: string) => `/artist/${id}`,
  playlist: (id: string) => `/playlist/${id}`,
  liked: () => '/liked',
  mix: (id: string) => `/mix/${encodeURIComponent(id)}`,
  radio: (kind: 'track' | 'artist' | 'album' | 'playlist', id: string) => `/radio/${kind}/${id}`,
  genre: (name: string) => `/genre/${encodeURIComponent(name)}`,
  albums: () => '/albums',
  artists: () => '/artists',
  topArtists: () => '/artists/top',
  topSongs: (year: number) => `/top-songs/${year}`,
  profile: () => '/profile',
  history: () => '/history',
  downloads: () => '/downloads',
  settings: () => '/settings',
  dashboard: (tab?: string) => (tab ? `/dashboard/${tab}` : '/dashboard'),
  quickConnect: () => '/quick-connect',
};
