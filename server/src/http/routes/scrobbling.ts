import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

export function registerScrobblingRoutes(implement: Implement, { scrobbling }: Services) {
  implement(routes.scrobbling, ({ user }) => scrobbling.status(user.id));
  implement(routes.lastfmStart, ({ user }) => scrobbling.lastfmStart(user.id));
  implement(routes.lastfmFinish, ({ user }) => scrobbling.lastfmFinish(user.id));
  implement(routes.lastfmUnlink, ({ user }) => scrobbling.unlink(user.id, 'lastfm'));
  implement(routes.listenbrainzLink, ({ user, body }) => scrobbling.listenbrainzLink(user.id, body.token));
  implement(routes.listenbrainzUnlink, ({ user }) => scrobbling.unlink(user.id, 'listenbrainz'));
}
