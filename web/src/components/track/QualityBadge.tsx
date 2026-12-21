// Spotify's green "Lossless" tag, but saying what it is: FLAC 44.1kHz,
// FLAC 24-bit 96kHz, MP3 320kbps, AAC 320kbps. It names what is actually
// reaching the listener: every device is sent the original file, so that is
// the file's own format. Green when that is lossless.
import type { Track } from '@slopify/contract';
import { t } from '../../lib/i18n.ts';
import { session } from '../../state/session.ts';

export type AudioFormat = Track['format'];
export interface Quality { text: string; lossless: boolean }

const khz = (hz: number) => { const k = hz / 1000; return `${Number.isInteger(k) ? k : k.toFixed(1)}kHz`; };

/** The short name of a codec as the tag reader spells it ("MPEG 1 Layer 3" is MP3). */
export function codecName(codec: string): string {
  if (/layer 3|mp3/i.test(codec)) return 'MP3';
  if (/aac/i.test(codec)) return 'AAC';
  if (/vorbis/i.test(codec)) return 'Vorbis';
  if (/pcm/i.test(codec)) return 'WAV';
  return codec;
}
export const isLossless = (codec: string | null) => !!codec && /flac|alac|pcm|wav|aiff|ape|monkey|wavpack|dsd|dsf/i.test(codec);

export function formatLabel(f: AudioFormat | null | undefined): string | null {
  if (!f?.codec) return null;
  const codec = codecName(f.codec);
  if (isLossless(f.codec)) return [codec, f.bitDepth && f.bitDepth > 16 ? `${f.bitDepth}-bit` : null, f.sampleRate ? khz(f.sampleRate) : null].filter(Boolean).join(' ');
  return f.bitrate ? `${codec} ${Math.round(f.bitrate / 1000)}kbps` : codec;
}

export function qualityOf(f: AudioFormat | null | undefined): Quality | null {
  const text = formatLabel(f);
  return text ? { text, lossless: isLossless(f!.codec) } : null;
}

/** The now-playing track's format, as { text, lossless } (or null). */
export function useQuality(): Quality | null {
  // The text first: a new session for the same song must not re-render.
  const text = session.use((s) => formatLabel(s?.current?.track.format));
  const lossless = session.use((s) => isLossless(s?.current?.track.format.codec ?? null));
  return text ? { text, lossless } : null;
}

export function QualityBadge({ quality, className = '' }: { quality: Quality | null; className?: string }) {
  if (!quality) return null;
  return (
    <span className={`quality-badge ${quality.lossless ? 'lossless' : ''} ${className}`} title={quality.lossless ? t('Lossless') : t('Compressed')}>
      {quality.text}
    </span>
  );
}
