// This device's volume: the speaker button (mute) and the slider. It sets
// the level this device plays at; while the sound is on another device it
// still shows and keeps this device's own level.
import type { CSSProperties } from 'react';
import { t } from '../../lib/i18n.ts';
import { volume } from '../../player/output.ts';
import { VolumeGlyph } from './icons.tsx';

export function VolumeControl() {
  const level = Math.round(volume.use() * 100);
  const set = (n: number) => volume.set(Math.max(0, Math.min(100, n)) / 100);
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
