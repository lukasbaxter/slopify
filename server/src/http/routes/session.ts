import { routes } from '@slopify/contract';
import type { FastifyRequest } from 'fastify';
import type { Implement, Services } from '../app.ts';

/** The device a request comes from, when it says so. */
const asking = (req: FastifyRequest) => {
  const id = req.headers['x-device-id'];
  return typeof id === 'string' && id ? id.slice(0, 64) : undefined;
};

export function registerSessionRoutes(implement: Implement, { sessions, outputs }: Services) {
  implement(routes.session, ({ user }) => sessions.view(user.id));
  implement(routes.sessionQueue, ({ user, query }) => sessions.queue(user.id, query.offset, query.limit));
  implement(routes.sessionDevices, ({ user }) => sessions.devices(user.id));
  implement(routes.setDeviceVolume, async ({ user, params, body }) => {
    await outputs.setVolume(params.id, body.level);
    return sessions.devices(user.id);
  });

  implement(routes.play, ({ user, body, req }) => sessions.play(user.id, asking(req), body));
  implement(routes.pause, ({ user }) => sessions.pause(user.id));
  implement(routes.resume, ({ user, req }) => sessions.resume(user.id, asking(req)));
  implement(routes.next, ({ user }) => sessions.next(user.id));
  implement(routes.previous, ({ user }) => sessions.previous(user.id));
  implement(routes.seek, ({ user, body }) => sessions.seek(user.id, body.positionMs));
  implement(routes.setRepeat, ({ user, body }) => sessions.setRepeat(user.id, body.repeat));
  implement(routes.setShuffle, ({ user, body }) => sessions.setShuffle(user.id, body.shuffle));
  implement(routes.transfer, ({ user, body }) => sessions.transfer(user.id, body.deviceId, body.play));
  implement(routes.setSleep, ({ user, body }) => sessions.setSleep(user.id, body.sleep));

  implement(routes.queueAdd, ({ user, body }) => sessions.add(user.id, body.trackIds, body.where));
  implement(routes.queueRemove, ({ user, body }) => sessions.remove(user.id, body.entryIds));
  implement(routes.queueRestore, ({ user, body }) => sessions.restore(user.id, body.entryId, body.trackId, body.index));
  implement(routes.queueClear, ({ user }) => sessions.clear(user.id));
  implement(routes.queueMove, ({ user, params, body }) => sessions.move(user.id, params.entryId, body.to));
  implement(routes.queuePlay, ({ user, params, req }) => sessions.playEntry(user.id, params.entryId, asking(req)));

  implement(routes.reportPlayback, ({ user, body }) => {
    const { device, ...report } = body;
    return sessions.report(user.id, device, report);
  });
}
