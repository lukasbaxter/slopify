import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

const OK = { ok: true } as const;

export function registerRecoRoutes(implement: Implement, { hidden, mixer, sessions, library }: Services) {
  implement(routes.hiddenTrackIds, ({ user }) => hidden.ids(user.id));
  implement(routes.hideTrack, ({ user, params }) => {
    hidden.add(user.id, params.id);
    sessions.hide(user.id, params.id);
    return OK;
  });
  implement(routes.unhideTrack, ({ user, params }) => (hidden.remove(user.id, params.id), OK));
  implement(routes.radio, ({ user, params, query }) => {
    const radio = mixer.radio(user.id, params, query.fresh === '1');
    return { seed: params, name: radio.name, tracks: library.tracks(radio.trackIds) };
  });
}
