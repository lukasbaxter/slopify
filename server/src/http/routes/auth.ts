import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

const OK = { ok: true as const };

export function registerAuthRoutes(implement: Implement, { accounts }: Services) {
  implement(routes.login, ({ body, req }) => accounts.login({ ...body, address: req.ip }));

  implement(routes.logout, ({ tokenId }) => {
    accounts.logout(tokenId);
    return OK;
  });

  implement(routes.me, ({ user }) => user);

  implement(routes.changePassword, async ({ user, tokenId, body }) => {
    await accounts.changePassword(user, tokenId, body.current, body.password);
    return OK;
  });

  implement(routes.devices, ({ user, tokenId }) => accounts.listDevices(user.id, tokenId));

  implement(routes.revokeDevice, ({ user, params }) => {
    accounts.revokeDevice(user.id, params.id);
    return OK;
  });

  implement(routes.listUsers, () => accounts.listUsers());

  implement(routes.createUser, ({ body }) => accounts.createUser(body.name, body.role));

  implement(routes.setUserRole, ({ params, body }) => accounts.setRole(params.id, body.role));

  implement(routes.resetUserPassword, ({ params }) => accounts.resetPassword(params.id));

  implement(routes.deleteUser, ({ params }) => {
    accounts.deleteUser(params.id);
    return OK;
  });
}
