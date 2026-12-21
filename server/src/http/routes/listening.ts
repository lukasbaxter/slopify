import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

export function registerListeningRoutes(implement: Implement, { plays, prefs }: Services) {
  implement(routes.recordPlay, ({ user, body }) => ({ recorded: plays.record(user.id, body) }));
  implement(routes.home, ({ user }) => plays.home(user.id));
  implement(routes.topSongsYears, ({ user, query }) => plays.topSongsYears(user.id, query.tzOffset));
  implement(routes.topSongs, ({ user, params, query }) => plays.topSongs(user.id, params.year, query.tzOffset));
  implement(routes.history, ({ user, query }) => plays.history(user.id, query.before, query.limit));
  implement(routes.historyStats, ({ user, query }) => plays.stats(user.id, query.range, query.tzOffset));
  implement(routes.prefs, ({ user }) => prefs.get(user.id));
  implement(routes.setPrefs, ({ user, body }) => prefs.patch(user.id, body));
}
