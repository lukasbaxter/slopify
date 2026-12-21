import { useCallback, useEffect, useMemo, useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { type QueueEntry, type SessionState, session } from '../../state/session.ts';

/** A queue entry with its position in the whole queue, which is what a move names. */
export interface Placed { entry: QueueEntry; pos: number }

/**
 * Spotify's "PLAYING FROM <KIND>" / "<name>" pair for the session's context,
 * shared by the now-playing header and the queue page. Always both lines:
 * a context we cannot name falls back to "PLAYING FROM" / "Your Library".
 */
export function playingFrom(context: SessionState['context'] | undefined): { kind: string; name: string } {
  const fallback = { kind: t('PLAYING FROM'), name: t('Your Library') };
  if (!context) return fallback;
  switch (context.kind) {
    case 'liked': return { kind: t('PLAYING FROM PLAYLIST'), name: t('Liked Songs') };
    case 'album': return context.name ? { kind: t('PLAYING FROM ALBUM'), name: context.name } : fallback;
    case 'artist': return context.name ? { kind: t('PLAYING FROM ARTIST'), name: context.name } : fallback;
    case 'playlist':
    case 'radio': return { kind: t('PLAYING FROM PLAYLIST'), name: context.name || t('Playlist') };
    default: return context.name ? { kind: t('PLAYING FROM'), name: context.name } : fallback;
  }
}

const PAGE = 500;
/** Everything in the queue from a position on, a page at a time. */
async function queueFrom(offset: number): Promise<QueueEntry[]> {
  const items: QueueEntry[] = [];
  for (;;) {
    const page = await call(routes.sessionQueue, { query: { offset: offset + items.length, limit: PAGE } });
    items.push(...page.items);
    if (!page.items.length || offset + items.length >= page.total) return items;
  }
}

const NONE: QueueEntry[] = [];
// What the session shows of the queue: when any of it changes, the list is read again.
const shape = (s: SessionState | null) =>
  (s ? `${s.index}/${s.length}/${s.shuffle}/${s.current?.id ?? ''}/${s.upNext.map((e) => `${e.id}${e.origin}`).join(',')}` : '');

/**
 * What is coming up, split as Spotify does: what was queued by hand, then the
 * rest of what was picked. The session carries only the next few entries, so
 * the whole list is read from the server; until it arrives those few stand in.
 * `reload`: read it again after an edit the session's own few entries may not show.
 */
export function useQueue() {
  const current = session.use((s) => s?.current ?? null);
  const index = session.use((s) => s?.index ?? -1);
  const length = session.use((s) => s?.length ?? 0);
  const upNext = session.use((s) => s?.upNext ?? NONE);
  const seen = session.use(shape);
  const [loaded, setLoaded] = useState<QueueEntry[] | null>(null);
  const [asked, setAsked] = useState(0);
  const reload = useCallback(() => setAsked((n) => n + 1), []);

  useEffect(() => {
    let stale = false;
    const from = (session.get()?.index ?? -1) + 1;
    queueFrom(from).then((items) => { if (!stale) setLoaded(items); }, () => {});
    return () => { stale = true; };
  }, [seen, asked]);

  return useMemo(() => {
    // Something else was put on since the list was read: the session's own few are right.
    const replaced = !!loaded && !!upNext[0] && !loaded.some((e) => e.id === upNext[0]!.id);
    let upcoming = loaded && !replaced ? loaded : upNext;
    // The song moved on before the list was read again: what is left of it still stands.
    const at = current ? upcoming.findIndex((e) => e.id === current.id) : -1;
    if (at >= 0) upcoming = upcoming.slice(at + 1);
    const placed: Placed[] = upcoming.map((entry, i) => ({ entry, pos: index + 1 + i }));
    const byHand = (p: Placed) => p.entry.origin === 'next' || p.entry.origin === 'queue';
    return { current, index, length, queued: placed.filter(byHand), fromContext: placed.filter((p) => !byHand(p)), reload };
  }, [loaded, upNext, current, index, length, reload]);
}
