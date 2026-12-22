// The volume: the speaker button (mute) and the slider. It sets the level
// this device plays at, or the network speaker's while the music is on one;
// while the sound is on another of the account's own devices it still shows
// and keeps this device's own level.
import type { CSSProperties } from 'react';
import { t } from '../../lib/i18n.ts';
import { useVolume } from './useVolume.ts';
import { VolumeGlyph } from './icons.tsx';

export function VolumeControl() {
  const { level, set } = useVolume();
  return (
    <div className="player-volume" title={t('Volume {n}%', { n: level })}>
      {/* Spotify's speaker glyph, one arc per volume band; click = mute toggle. */}
      <button className="vol-ico" onClick={() => set(level > 0 ? 0 : 60)} title={level > 0 ? t('Mute') : t('Unmute')}>
        <VolumeGlyph level={level} />
      </button>
      <input
        type="range" min="0" max="100" value={level}
        onChange={(e) => set(Number(e.target.value))}
        style={{ '--pct': `${level}%` } as CSSProperties}
      />
    </div>
  );
}
