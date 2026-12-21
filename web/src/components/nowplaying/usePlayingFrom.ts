import { t } from '../../lib/i18n.ts';
import { session } from '../../state/session.ts';

export interface PlayingFrom { kind: string; name: string }

/**
 * Spotify's "PLAYING FROM <KIND>" / "<name>" pair for the session's context,
 * shared by the now-playing header and the queue page. Always both lines:
 * a context we cannot name falls back to "PLAYING FROM" / "Your Library".
 */
export function usePlayingFrom(): PlayingFrom {
  const kind = session.use((s) => s?.context?.kind ?? null);
  const name = session.use((s) => s?.context?.name ?? null);
  if (kind === 'liked') return { kind: t('PLAYING FROM PLAYLIST'), name: t('Liked Songs') };
  if (kind === 'album' && name) return { kind: t('PLAYING FROM ALBUM'), name };
  if (kind === 'artist' && name) return { kind: t('PLAYING FROM ARTIST'), name };
  if (kind === 'radio') return { kind: t('PLAYING FROM PLAYLIST'), name: name || t('Playlist') };
  if ((kind === 'playlist' || kind === 'tracks') && name) return { kind: t('PLAYING FROM PLAYLIST'), name };
  return { kind: t('PLAYING FROM'), name: t('Your Library') };
}
