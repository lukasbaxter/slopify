import { routes } from '@slopify/contract';
import { notFound } from '../../core/errors.ts';
import type { Implement, Services } from '../app.ts';

export function registerLyricsRoutes(implement: Implement, { lyrics }: Services) {
  implement(routes.lyrics, async ({ params }) => {
    const found = await lyrics.get(params.id, { timing: true });
    if (!found) throw notFound('lyrics');
    return found;
  });
  implement(routes.refreshLyrics, async ({ params }) => {
    const found = await lyrics.get(params.id, { fresh: true });
    if (!found) throw notFound('lyrics');
    return found;
  });
}
