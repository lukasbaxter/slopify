// The app's words in the person's language. English is the source and the
// key: t('Add to queue') is the translation from locales/<code>.json, or the
// English itself when there is none yet, so a missing string never shows a
// key. {name} placeholders are filled from the second argument.
//
// Which language: the person's own pick (Settings, kept in their prefs and
// here), else the browser's. The dictionary is loaded before the first
// render and a change reloads the page, so no component re-renders for it.
export const LANGUAGES: [code: string, name: string][] = [
  ['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['it', 'Italiano'],
  ['pt-BR', 'Português (Brasil)'], ['nl', 'Nederlands'], ['pl', 'Polski'], ['ru', 'Русский'], ['uk', 'Українська'],
  ['tr', 'Türkçe'], ['sv', 'Svenska'], ['da', 'Dansk'], ['nb', 'Norsk bokmål'], ['fi', 'Suomi'], ['cs', 'Čeština'],
  ['ja', '日本語'], ['ko', '한국어'], ['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['id', 'Bahasa Indonesia'], ['vi', 'Tiếng Việt'],
];

const USER_KEY = 'slopify.lang.user'; // the person's pick, '' = automatic
const files = import.meta.glob<{ default: Record<string, string> }>('../locales/*.json');

let dict: Record<string, string> | null = null;
let current = 'en';

const read = (k: string) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const write = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } };

/** The closest language we have for a code like 'pt', 'pt-PT', 'zh-Hant-TW' or 'no'. */
export function match(code: string | null | undefined): string | null {
  if (!code || code === 'auto') return null;
  const c = String(code).replace('_', '-').toLowerCase();
  const exact = LANGUAGES.find(([k]) => k.toLowerCase() === c);
  if (exact) return exact[0];
  if (c.startsWith('zh')) return /tw|hk|mo|hant/.test(c) ? 'zh-TW' : 'zh-CN';
  if (c === 'no' || c.startsWith('nn') || c.startsWith('no-') || c.startsWith('nb')) return 'nb';
  const base = c.split('-')[0];
  return LANGUAGES.find(([k]) => k.toLowerCase().split('-')[0] === base)?.[0] ?? null;
}

export function resolve(user = read(USER_KEY), browser: readonly string[] = typeof navigator !== 'undefined' ? navigator.languages || [navigator.language] : []): string {
  return match(user) || browser.map(match).find(Boolean) || 'en';
}

export const language = () => current;
export const userLanguage = () => read(USER_KEY);

/** Marks text in a module-level constant for translation; show it with t(value) when rendering. */
export const N_ = (s: string) => s;

export function t(s: string, vars?: Record<string, string | number | null | undefined>): string {
  let out = (dict && dict[s]) || s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => String(vars[k] ?? m));
  return out;
}

/** Loads the dictionary for the resolved language. Called once before the first render. */
export async function loadLanguage(): Promise<string> {
  current = resolve();
  document.documentElement.lang = current;
  const load = files[`../locales/${current}.json`];
  if (current !== 'en' && load) {
    try { dict = (await load()).default; } catch { dict = null; }
  }
  return current;
}

/**
 * The person's pick ('' = automatic), from Settings or their prefs. Returns
 * whether it changes what is shown; then the page reloads, unless `reload`
 * is false (a pick made on another device).
 */
export function setUserLanguage(code: string, { reload = true } = {}): boolean {
  const before = resolve();
  write(USER_KEY, code || '');
  const changed = resolve() !== before;
  // A moment first, so the pick that caused this has been saved to the account.
  if (changed && reload) setTimeout(() => window.location.reload(), 800);
  return changed;
}
