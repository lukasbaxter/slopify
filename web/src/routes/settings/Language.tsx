import { LANGUAGES, t, userLanguage } from '../../lib/i18n.ts';
import { prefs } from '../../state/prefs.ts';
import { Field, Section, savePrefs } from './parts.tsx';

export function Language() {
  prefs.use((p) => p.language);
  return (
    <Section id="language" title={t('Language')}>
      <Field>
        <select value={userLanguage()} onChange={(e) => savePrefs({ language: e.target.value })}>
          <option value="">{t('Automatic')}</option>
          {LANGUAGES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </Field>
    </Section>
  );
}
