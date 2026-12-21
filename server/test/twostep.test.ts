import assert from 'node:assert/strict';
import test from 'node:test';
import { codeAt, newSecret, setupUri, stepAt, verifyCode } from '../src/auth/totp.ts';
import { testServer } from './helpers.ts';

test('the codes are the ones every authenticator app makes (RFC 6238)', () => {
  // The RFC's own secret ("12345678901234567890") and times, last six digits.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(codeAt(secret, stepAt(59_000)), '287082');
  assert.equal(codeAt(secret, stepAt(1_111_111_109_000)), '081804');
  assert.equal(codeAt(secret, stepAt(20_000_000_000_000)), '353130');
  const now = 1_800_000_000_000;
  const step = stepAt(now);
  assert.equal(verifyCode(secret, codeAt(secret, step), 0, now), step);
  assert.equal(verifyCode(secret, codeAt(secret, step - 1), 0, now), step - 1, 'a clock half a minute off still works');
  assert.equal(verifyCode(secret, codeAt(secret, step - 2), 0, now), null);
  assert.equal(verifyCode(secret, codeAt(secret, step), step, now), null, 'a code works once');
  assert.equal(verifyCode(secret, 'abcdef', 0, now), null);
  assert.match(newSecret(), /^[A-Z2-7]{32}$/);
  assert.equal(setupUri('ABC', 'jo anne', 'My Music'), 'otpauth://totp/My%20Music:jo%20anne?secret=ABC&issuer=My%20Music&algorithm=SHA1&digits=6&period=30');
});

async function setup() {
  const s = await testServer({ loginAttemptsPerMinute: 50 });
  const token = await s.login('admin', 'first-password');
  const me = (method: string, path: string, body?: unknown) => s.call(method, path, { token, body });
  const signIn = (code?: string) => s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password', ...(code && { code }) } });
  const code = (secret: string) => codeAt(secret, stepAt(s.clock.now));
  /** On, with the secret and the recovery codes. */
  const turnOn = async () => {
    const { secret } = (await me('POST', '/auth/two-step/setup', { password: 'first-password' })).body;
    const { recoveryCodes } = (await me('POST', '/auth/two-step/enable', { code: code(secret) })).body;
    s.clock.now += 30_000;
    return { secret: secret as string, recoveryCodes: recoveryCodes as string[] };
  };
  return { ...s, token, me, signIn, code, turnOn };
}

test('two-step sign-in is turned on with a code from the app, and then asked for', async () => {
  const s = await setup();
  assert.deepEqual((await s.me('GET', '/auth/two-step')).body, { enabled: false, recoveryCodesLeft: 0 });
  assert.equal((await s.me('POST', '/auth/two-step/setup', { password: 'wrong' })).status, 401);
  const start = (await s.me('POST', '/auth/two-step/setup', { password: 'first-password' })).body;
  assert.match(start.uri, /^otpauth:\/\/totp\/Slopify:admin\?secret=[A-Z2-7]{32}&/);
  // Not on until a code proves the app has the secret.
  assert.equal((await s.signIn()).status, 200);
  assert.equal((await s.me('POST', '/auth/two-step/enable', { code: '000000' })).body.error, 'code_wrong');
  const on = await s.me('POST', '/auth/two-step/enable', { code: s.code(start.secret) });
  assert.equal(on.body.recoveryCodes.length, 10);
  assert.match(on.body.recoveryCodes[0], /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.deepEqual((await s.me('GET', '/auth/two-step')).body, { enabled: true, recoveryCodesLeft: 10 });
  assert.equal((await s.me('GET', '/auth/me')).body.twoStep, true);
  assert.equal((await s.me('POST', '/auth/two-step/setup', { password: 'first-password' })).status, 409);

  // The password alone: told to ask for the code. The code that turned it on does not work a second time.
  const asked = await s.signIn();
  assert.deepEqual([asked.status, asked.body.error], [401, 'code_required']);
  assert.equal((await s.signIn(s.code(start.secret))).body.error, 'code_wrong');
  s.clock.now += 30_000;
  const fresh = s.code(start.secret);
  assert.equal((await s.signIn(` ${fresh.slice(0, 3)} ${fresh.slice(3)} `)).status, 200);
  assert.equal((await s.signIn(fresh)).body.error, 'code_wrong');
  // Whether an account has it on is not told to someone without the password.
  const stranger = await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'guess' } });
  assert.deepEqual([stranger.status, stranger.body.error], [401, 'unauthorized']);
  // Asking for the code is not a failed sign-in; a wrong code is.
  const events = (await s.me('GET', '/audit')).body.map((e: any) => e.event);
  assert.equal(events.filter((e: string) => e === 'login.failed').length, 3);
  assert.ok(events.includes('two-step.on'));
});

test('a recovery code works once in place of a code; new ones replace the old', async () => {
  const s = await setup();
  const { recoveryCodes } = await s.turnOn();
  assert.equal((await s.signIn(recoveryCodes[0]!.toUpperCase())).status, 200);
  assert.equal((await s.signIn(recoveryCodes[0])).body.error, 'code_wrong');
  assert.equal((await s.me('GET', '/auth/two-step')).body.recoveryCodesLeft, 9);
  assert.equal((await s.signIn('abcde-fghjk')).body.error, 'code_wrong');

  assert.equal((await s.me('POST', '/auth/two-step/recovery-codes', { password: 'nope' })).status, 401);
  const again = (await s.me('POST', '/auth/two-step/recovery-codes', { password: 'first-password' })).body.recoveryCodes;
  assert.equal(again.length, 10);
  assert.equal((await s.signIn(recoveryCodes[1])).body.error, 'code_wrong');
  assert.equal((await s.signIn(again[0])).status, 200);
});

test('turning it off takes password and code; an admin or the command line can do it for someone locked out', async () => {
  const s = await setup();
  const { secret, recoveryCodes } = await s.turnOn();
  assert.equal((await s.me('POST', '/auth/two-step/disable', { password: 'wrong', code: s.code(secret) })).status, 401);
  assert.equal((await s.me('POST', '/auth/two-step/disable', { password: 'first-password', code: '123456' })).body.error, 'code_wrong');
  assert.equal((await s.me('POST', '/auth/two-step/disable', { password: 'first-password', code: recoveryCodes[3] })).status, 200);
  assert.deepEqual((await s.me('GET', '/auth/two-step')).body, { enabled: false, recoveryCodesLeft: 0 });
  assert.equal((await s.signIn()).status, 200);

  // Someone else, locked out: the admin resets it, and they are signed out everywhere.
  const made = (await s.me('POST', '/users', { name: 'bo', role: 'user' })).body;
  const first = await s.login('bo', made.temporaryPassword);
  await s.call('POST', '/auth/password', { token: first, body: { password: 'bo-new-password' } });
  const bo = (method: string, path: string, body?: unknown) => s.call(method, path, { token: first, body });
  const boSecret = (await bo('POST', '/auth/two-step/setup', { password: 'bo-new-password' })).body.secret;
  assert.equal((await bo('POST', '/auth/two-step/enable', { code: s.code(boSecret) })).status, 200);
  assert.equal((await bo('DELETE', `/users/${made.user.id}/two-step`)).status, 403);
  const reset = await s.me('DELETE', `/users/${made.user.id}/two-step`);
  assert.deepEqual([reset.status, reset.body.twoStep], [200, false]);
  assert.equal((await bo('GET', '/auth/me')).status, 401);
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'bo', password: 'bo-new-password' } })).status, 200);

  await s.turnOn();
  assert.equal(s.services.accounts.resetTwoStepByName('admin').twoStep, false);
  assert.equal((await s.signIn()).status, 200);
});

test('an account can have an address; only admins see or set it, and no two accounts share one', async () => {
  const s = await setup();
  const made = (await s.me('POST', '/users', { name: 'bo', role: 'user' })).body;
  const set = await s.me('PUT', `/users/${made.user.id}/email`, { email: 'Bo@Example.org' });
  assert.deepEqual([set.status, set.body.email], [200, 'bo@example.org']);
  const users = (await s.me('GET', '/users')).body;
  assert.deepEqual(users.map((u: any) => [u.name, u.email]), [['admin', null], ['bo', 'bo@example.org']]);
  const mine = users.find((u: any) => u.name === 'admin').id;
  assert.equal((await s.me('PUT', `/users/${mine}/email`, { email: 'BO@example.org' })).status, 409);
  assert.equal((await s.me('PUT', `/users/${mine}/email`, { email: 'not an address' })).status, 400);
  assert.equal((await s.me('PUT', `/users/${made.user.id}/email`, { email: null })).body.email, null);
  assert.equal('email' in (await s.me('GET', '/auth/me')).body, false);
});
