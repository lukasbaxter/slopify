import { N_, t } from '../../lib/i18n.ts';
import { type Prefs, prefs } from '../../state/prefs.ts';
import { Field, Section, savePrefs } from './parts.tsx';

export type QualityId = NonNullable<Prefs['quality']>;
export const QUALITIES: { id: QualityId; label: string; hint?: string }[] = [
  { id: 'original', label: N_('Lossless (original file)') },
  { id: 'high', label: N_('Very high (320 kbps)'), hint: N_('MP3 transcode. Good for a phone on data.') },
  { id: 'normal', label: N_('Normal (160 kbps)') },
  { id: 'low', label: N_('Low (96 kbps)') },
];

// Crossfade lengths offered (seconds; 0 = off), as Spotify's slider runs 0-12.
export const CROSSFADES = [0, 1, 2, 3, 5, 8, 12];
export const crossfadeLabel = (sec: unknown) => { const n = Number(sec) || 0; return n ? (n === 1 ? t('1 second') : t('{n} seconds', { n })) : t('Off'); };

export function Playback() {
  const p = prefs.use();
  const hint = QUALITIES.find((q) => q.id === (p.quality || 'original'))?.hint;
  return (
    <Section id="playback" title={t('Playback')}>
      <Field label={t('Streaming quality')} hint={hint ? t(hint) : undefined}>
        <select value={p.quality || 'original'} onChange={(e) => savePrefs({ quality: e.target.value as QualityId })}>
          {QUALITIES.map((q) => <option key={q.id} value={q.id}>{t(q.label)}</option>)}
        </select>
      </Field>
      <Field label={t('Normalize volume')}>
        <select value={p.normalize === false ? 'off' : 'on'} onChange={(e) => savePrefs({ normalize: e.target.value === 'on' })}>
          <option value="on">{t('On')}</option>
          <option value="off">{t('Off')}</option>
        </select>
      </Field>
      <Field label={t('Crossfade')}>
        <select value={String(Number(p.crossfade) || 0)} onChange={(e) => savePrefs({ crossfade: Number(e.target.value) })}>
          {CROSSFADES.map((sec) => <option key={sec} value={sec}>{crossfadeLabel(sec)}</option>)}
        </select>
      </Field>
      <Field label={t('Gapless playback')}>
        <select value={p.gapless === false ? 'off' : 'on'} onChange={(e) => savePrefs({ gapless: e.target.value === 'on' })}>
          <option value="on">{t('On')}</option>
          <option value="off">{t('Off')}</option>
        </select>
      </Field>
    </Section>
  );
}
