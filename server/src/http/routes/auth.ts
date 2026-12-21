import { plainAddress } from '../../core/proxy.ts';
import { routes } from '@slopify/contract';
import { HttpError, badRequest, notFound, tooMany } from '../../core/errors.ts';
import { RateLimit } from '../../core/limits.ts';
import type { Implement, Services } from '../app.ts';

const OK = { ok: true as const };

export function registerAuthRoutes(implement: Implement, { accounts, audit, artwork, blocklist, passkeys, mail, pairing }: Services) {
  implement(routes.login, async ({ body, req }) => {
    try {
      return await accounts.login({ ...body, address: req.from });
    } catch (err) {
      if (err instanceof HttpError && err.status === 401 && err.code !== 'code_required') {
        audit.record({ event: 'login.failed', target: body.username, address: req.from });
        if (blocklist.failed(req.from, body.username)) audit.record({ event: 'address.blocked', target: req.from, address: req.from });
      }
      throw err;
    }
  });

  implement(routes.register, async ({ body, req }) => {
    const made = await accounts.register({ ...body, address: req.from });
    audit.record({ event: 'user.registered', actor: made.user, target: made.user.name, address: req.from, details: { by: 'invitation' } });
    return made;
  });

  implement(routes.setAvatar, ({ user, body }) => {
    const art = artwork.store(body, Date.now());
    if (!art) throw badRequest('That is not a picture (JPEG, PNG, WebP or GIF)');
    return accounts.setAvatar(user.id, art);
  });

  implement(routes.removeAvatar, ({ user }) => accounts.setAvatar(user.id, null));

  implement(routes.revokeOtherDevices, ({ user, tokenId }) => ({ revoked: accounts.revokeOtherDevices(user.id, tokenId) }));

  implement(routes.createInvite, ({ user, req }) => {
    const made = accounts.createInvite(user.id);
    audit.record({ event: 'invite.created', actor: user, address: req.from, details: { expiresAt: made.expiresAt } });
    return made;
  });

  implement(routes.householdToken, ({ user, params, body, req }) => {
    const device = body?.device ?? 'Home Assistant';
    const token = accounts.householdToken(params.id, device);
    audit.record({ event: 'household-token.created', actor: user, target: params.id, address: req.from, details: { device } });
    return { token };
  });

  implement(routes.audit, ({ query }) => audit.list(query.before, query.limit));

  implement(routes.logout, ({ tokenId }) => {
    accounts.logout(tokenId);
    return OK;
  });

  implement(routes.me, ({ user }) => user);

  implement(routes.changePassword, async ({ user, tokenId, body, req }) => {
    await accounts.changePassword(user, tokenId, body.current, body.password);
    audit.record({ event: 'password.changed', actor: user, target: user.id, address: req.from });
    return OK;
  });

  implement(routes.signInMethods, () => ({ password: true, passkeys: passkeys.enabled, mail: mail.enabled }));

  implement(routes.quickConnect, ({ body, req }) => pairing.quickStart(body?.device ?? '', body?.kind ?? 'tv', req.from));
  implement(routes.finishQuickConnect, ({ body, req }) => {
    const result = pairing.quickFinish(body.secret);
    if (!result) throw notFound('device waiting');
    if (result.approved) audit.record({ event: 'login.quick-connect', actor: result.user, target: result.user.name, address: req.from });
    return result;
  });
  implement(routes.lookQuickConnect, ({ user, params }) => pairing.quickLook(user.id, params.code));
  implement(routes.approveQuickConnect, ({ user, params, req }) => {
    const approved = pairing.quickApprove(user.id, params.code);
    audit.record({ event: 'quick-connect.approved', actor: user, target: user.name, address: req.from, details: approved });
    return approved;
  });
  implement(routes.startPairing, ({ user }) => pairing.start(user.id));
  implement(routes.finishPairing, ({ body, req }) => {
    try {
      const signedIn = pairing.finish(body.code, body.device, body.kind);
      audit.record({ event: 'login.paired', actor: signedIn.user, target: signedIn.user.name, address: req.from, details: { device: body.device } });
      return signedIn;
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        audit.record({ event: 'login.failed', target: 'pairing code', address: req.from });
        if (blocklist.failed(req.from, 'pairing code')) audit.record({ event: 'address.blocked', target: req.from, address: req.from });
      }
      throw err;
    }
  });

  /** A wrong mailed code is a failed sign-in like a wrong password is. */
  const counted = async <T>(req: { from: string }, who: string, run: () => T | Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof HttpError && err.code === 'code_wrong') {
        audit.record({ event: 'login.failed', target: who, address: req.from, details: { by: 'mailed code' } });
        if (blocklist.failed(req.from, who)) audit.record({ event: 'address.blocked', target: req.from, address: req.from });
      }
      throw err;
    }
  };
  // One address may have codes mailed only so often, whoever they are for.
  const asked = new RateLimit(6, 10 * 60_000, Date.now);
  const mayAsk = (req: { from: string }) => {
    if (!asked.allow(req.from)) throw tooMany('Too many codes were asked for. Try again in a few minutes.');
  };
  implement(routes.forgotPassword, async ({ body, req }) => {
    mayAsk(req);
    await mail.ask(body.username, 'reset');
    return OK;
  });
  implement(routes.resetPassword, ({ body, req }) =>
    counted(req, body.username, async () => {
      const user = await mail.resetPassword(body.username, body.code, body.password);
      audit.record({ event: 'password.reset', target: user.name, address: req.from, details: { by: 'mailed code' } });
      return OK;
    }));
  implement(routes.mailLoginCode, async ({ body, req }) => {
    mayAsk(req);
    await mail.ask(body.username, 'login');
    return OK;
  });
  implement(routes.mailCodeLogin, ({ body, req }) =>
    counted(req, body.username, () => {
      const signedIn = mail.login({ login: body.username, code: body.code, twoStep: body.twoStep, device: body.device, kind: body.kind });
      audit.record({ event: 'login.mailed-code', actor: signedIn.user, target: signedIn.user.name, address: req.from });
      return signedIn;
    }));
  implement(routes.setEmail, async ({ user, body, req }) => {
    await accounts.mustKnowPassword(user.id, body.password);
    if (body.email === null) {
      accounts.setEmail(user.id, null);
      audit.record({ event: 'user.email', actor: user, target: user.name, address: req.from, details: { removed: true } });
      return { pending: null };
    }
    await mail.startEmail(user, body.email);
    return { pending: body.email.trim().toLowerCase() };
  });
  implement(routes.confirmEmail, ({ user, body, req }) => {
    mail.confirmEmail(user.id, body.code);
    audit.record({ event: 'user.email', actor: user, target: user.name, address: req.from });
    return accounts.listUsers().find((u) => u.id === user.id)!;
  });
  implement(routes.passkeyLoginOptions, () => passkeys.loginOptions());
  implement(routes.passkeyLogin, ({ body, req }) => {
    try {
      const { passkey, ...signedIn } = passkeys.login(body);
      audit.record({ event: 'login.passkey', actor: signedIn.user, target: signedIn.user.name, address: req.from, details: { passkey } });
      return signedIn;
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        audit.record({ event: 'login.failed', target: 'passkey', address: req.from, details: { why: err.message } });
        if (blocklist.failed(req.from, 'passkey')) audit.record({ event: 'address.blocked', target: req.from, address: req.from });
      }
      throw err;
    }
  });
  implement(routes.passkeys, ({ user }) => passkeys.list(user.id));
  implement(routes.passkeyRegisterOptions, ({ user, body }) => passkeys.registerOptions(user, body.password));
  implement(routes.passkeyRegister, ({ user, body, req }) => {
    const made = passkeys.register(user.id, body);
    audit.record({ event: 'passkey.added', actor: user, target: user.name, address: req.from, details: { passkey: made.name } });
    return made;
  });
  implement(routes.renamePasskey, ({ user, params, body }) => passkeys.rename(user.id, params.id, body.name));
  implement(routes.removePasskey, ({ user, params, req }) => {
    passkeys.remove(user.id, params.id);
    audit.record({ event: 'passkey.removed', actor: user, target: user.name, address: req.from });
    return OK;
  });
  implement(routes.removeUserPasskeys, ({ user, params, req }) => {
    const removed = passkeys.removeAll(params.id);
    audit.record({ event: 'passkey.removed', actor: user, target: params.id, address: req.from, details: { all: true, removed } });
    return { removed };
  });

  implement(routes.twoStep, ({ user }) => accounts.twoStep(user.id));
  implement(routes.startTwoStep, ({ user, body }) => accounts.startTwoStep(user.id, body.password));
  implement(routes.enableTwoStep, ({ user, body, req }) => {
    const codes = accounts.confirmTwoStep(user.id, body.code);
    audit.record({ event: 'two-step.on', actor: user, target: user.name, address: req.from });
    return codes;
  });
  implement(routes.disableTwoStep, async ({ user, body, req }) => {
    await accounts.stopTwoStep(user.id, body.password, body.code);
    audit.record({ event: 'two-step.off', actor: user, target: user.name, address: req.from });
    return OK;
  });
  implement(routes.newRecoveryCodes, async ({ user, body, req }) => {
    const codes = await accounts.newRecoveryCodes(user.id, body.password);
    audit.record({ event: 'two-step.recovery-codes', actor: user, target: user.name, address: req.from });
    return codes;
  });
  implement(routes.resetUserTwoStep, ({ user, params, req }) => {
    const changed = accounts.resetTwoStep(params.id);
    audit.record({ event: 'two-step.reset', actor: user, target: changed.name, address: req.from });
    return changed;
  });
  implement(routes.setUserEmail, ({ user, params, body, req }) => {
    const changed = accounts.setEmail(params.id, body.email);
    audit.record({ event: 'user.email', actor: user, target: changed.name, address: req.from });
    return changed;
  });

  implement(routes.devices, ({ user, tokenId }) => accounts.listDevices(user.id, tokenId));

  implement(routes.revokeDevice, ({ user, params }) => {
    accounts.revokeDevice(user.id, params.id);
    return OK;
  });

  implement(routes.listUsers, () => accounts.listUsers());

  implement(routes.createUser, async ({ user, body, req }) => {
    const made = await accounts.createUser(body.name, body.role);
    audit.record({ event: 'user.created', actor: user, target: made.user.name, address: req.from, details: { role: body.role } });
    return made;
  });

  implement(routes.rename, ({ user, body, req }) => {
    const changed = accounts.rename(user.id, body.name);
    audit.record({ event: 'user.renamed', actor: user, target: changed.name, address: req.from, details: { from: user.name } });
    return changed;
  });
  implement(routes.renameUser, ({ user, params, body, req }) => {
    const before = accounts.listUsers().find((u) => u.id === params.id)?.name;
    const changed = accounts.rename(params.id, body.name);
    audit.record({ event: 'user.renamed', actor: user, target: changed.name, address: req.from, details: { from: before } });
    return changed;
  });
  implement(routes.setUserRole, ({ user, params, body, req }) => {
    const changed = accounts.setRole(params.id, body.role);
    audit.record({ event: 'user.role', actor: user, target: changed.name, address: req.from, details: { role: body.role } });
    return changed;
  });

  implement(routes.resetUserPassword, async ({ user, params, req }) => {
    const reset = await accounts.resetPassword(params.id);
    audit.record({ event: 'password.reset', actor: user, target: reset.user.name, address: req.from });
    return reset;
  });

  implement(routes.deleteUser, ({ user, params, req }) => {
    accounts.deleteUser(params.id);
    audit.record({ event: 'user.deleted', actor: user, target: params.id, address: req.from });
    return OK;
  });

  implement(routes.blockedAddresses, () => blocklist.list());
  implement(routes.blockAddress, ({ user, body, req }) => {
    const plain = plainAddress(body.address);
    if (!plain) throw new HttpError(400, 'bad_request', 'That is not an address. Give one like 203.0.113.7');
    // Blocking the address you are at would shut you out with no way back in from here.
    if (plain === req.from) throw new HttpError(400, 'own_address', 'That is the address you are at now');
    blocklist.block(plain, body.reason);
    audit.record({ event: 'address.blocked', actor: user, target: plain, address: req.from });
    return blocklist.list().find((b) => b.address === plain)!;
  });
  implement(routes.allowedAddresses, () => blocklist.listAllowed());
  implement(routes.allowAddress, ({ user, body, req }) => {
    const plain = blocklist.allow(body.address, body.note);
    if (!plain) throw new HttpError(400, 'bad_request', 'That is not an address. Give one like 203.0.113.7');
    audit.record({ event: 'address.allowed', actor: user, target: plain, address: req.from });
    return blocklist.listAllowed().find((a) => a.address === plain)!;
  });
  implement(routes.disallowAddress, ({ user, params, req }) => {
    if (!blocklist.disallow(params.address)) throw new HttpError(404, 'not_found', 'That address is not on the list');
    audit.record({ event: 'address.disallowed', actor: user, target: params.address, address: req.from });
    return { ok: true as const };
  });
  implement(routes.blocking, () => blocklist.settings());
  implement(routes.setBlocking, ({ user, body, req }) => {
    const next = blocklist.setSettings(body);
    audit.record({ event: 'blocking.changed', actor: user, address: req.from, details: { ...next } });
    return next;
  });
  implement(routes.unblockAddress, ({ user, params, req }) => {
    if (!blocklist.unblock(params.address)) throw new HttpError(404, 'not_found', 'That address is not blocked');
    audit.record({ event: 'address.unblocked', actor: user, target: params.address, address: req.from });
    return OK;
  });
}
