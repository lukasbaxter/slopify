// The account's settings (theme, quality, language...). They follow the
// account to every device: kept on the server, and here for a quick start.
import { call, routes } from '../api/client.ts';
import { setUserLanguage } from '../lib/i18n.ts';
import { createStore, kept } from '../lib/store.ts';
import { type Theme, applyTheme } from '../lib/theme.ts';
import { onChange } from './session.ts';

export interface Prefs {
  theme?: Partial<Theme>;
  language?: string;
  quality?: 'original' | 'high' | 'normal' | 'low';
  normalize?: boolean;
  crossfade?: number;
  gapless?: boolean;
  [key: string]: unknown;
}

const KEY = 'slopify.prefs';
export const prefs = createStore<Prefs>(kept.read<Prefs>(KEY, {}));
applyTheme(prefs.get().theme);

function took(next: Prefs, { fromElsewhere = false } = {}) {
  prefs.set(next);
  kept.write(KEY, next);
  applyTheme(next.theme);
  if (typeof next.language === 'string') setUserLanguage(next.language, { reload: !fromElsewhere });
}

export const loadPrefs = async () => took((await call(routes.prefs)) as Prefs, { fromElsewhere: true });
onChange('prefs', () => void loadPrefs().catch(() => {}));

/** Changes some settings: shown at once, then saved. */
export async function updatePrefs(patch: Prefs) {
  took({ ...prefs.get(), ...patch });
  took((await call(routes.setPrefs, { body: patch })) as Prefs);
}
