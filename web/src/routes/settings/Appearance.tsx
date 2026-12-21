import type { CSSProperties } from 'react';
import { t } from '../../lib/i18n.ts';
import { DEFAULT_THEME, THEME_PRESETS, type Theme, themeEquals } from '../../lib/theme.ts';
import { prefs } from '../../state/prefs.ts';
import { Hint, Section, savePrefs } from './parts.tsx';

/** The four colours of the look, with what each one paints. */
export const themeColors = (): [key: keyof Theme, label: string, hint: string][] => [
  ['accent', t('Accent'), t('Play button, likes, the active track')],
  ['bg', t('Background'), t('The page behind everything')],
  ['surface', t('Surface'), t('Cards, menus, the queue panel')],
  ['fg', t('Text'), t('Titles and icons')],
];

export const useTheme = (): Theme => ({ ...DEFAULT_THEME, ...(prefs.use((p) => p.theme) || {}) });

export function Appearance() {
  const theme = useTheme();
  return (
    <Section id="appearance" title={t('Appearance')}>
      <Hint gap>{t('Saved to your account and applied to every Slopify you have open, instantly.')}</Hint>
      <div className="theme-presets">
        {THEME_PRESETS.map((p) => (
          <button key={p.name} className={`theme-preset ${themeEquals(p.theme, theme) ? 'on' : ''}`} onClick={() => savePrefs({ theme: p.theme })}
            style={{ '--p-bg': p.theme.bg, '--p-surface': p.theme.surface, '--p-accent': p.theme.accent, '--p-fg': p.theme.fg } as CSSProperties}>
            <span className="theme-swatch"><i /><i /><i /></span>
            {t(p.name)}
          </button>
        ))}
      </div>
      <div className="theme-colors">
        {themeColors().map(([k, label, hint]) => (
          <label key={k} className="theme-color">
            <input type="color" value={theme[k]} onChange={(e) => savePrefs({ theme: { ...theme, [k]: e.target.value } })} />
            <span className="theme-color-body"><b>{label}</b><small>{hint}</small></span>
            <code>{theme[k]}</code>
          </label>
        ))}
      </div>
      <button className="btn-secondary" style={{ marginTop: 16 }} onClick={() => savePrefs({ theme: DEFAULT_THEME })} disabled={themeEquals(theme, DEFAULT_THEME)}>{t('Reset to default')}</button>
    </Section>
  );
}
