// Which songs are liked. Kept whole (ids only), so a heart can be drawn
// anywhere without asking, and changed here first so it answers at once.
import { call, routes } from '../api/client.ts';
import { createStore } from '../lib/store.ts';
import { onChange } from './session.ts';

export const liked = createStore<ReadonlySet<string>>(new Set());

export async function loadLikes() {
  // The answer is id -> when it was liked.
  liked.set(new Set(Object.keys(await call(routes.likedTrackIds))));
}
onChange('likes', () => void loadLikes().catch(() => {}));

export const useLiked = (trackId: string | undefined) => liked.use((s) => !!trackId && s.has(trackId));

export async function setLiked(trackId: string, on: boolean) {
  const before = liked.get();
  const next = new Set(before);
  if (on) next.add(trackId); else next.delete(trackId);
  liked.set(next);
  try {
    await call(on ? routes.likeTrack : routes.unlikeTrack, { params: { id: trackId } });
  } catch (err) {
    liked.set(before);
    throw err;
  }
}
