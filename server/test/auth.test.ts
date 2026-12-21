import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '@slopify/contract';
import { testServer } from './helpers.ts';

test('health is public', async () => {
  const s = await testServer();
  const res = await s.call('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('sign in, see yourself, sign out', async () => {
  const s = await testServer();
  const res = await s.call('POST', '/auth/login', { body: { username: 'Admin', password: 'first-password' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.name, 'admin');
  assert.equal(res.body.user.role, 'admin');
  const token = res.body.token;

  assert.equal((await s.call('GET', '/auth/me', { token })).body.name, 'admin');
  assert.equal((await s.call('POST', '/auth/logout', { token })).status, 200);
  assert.equal((await s.call('GET', '/auth/me', { token })).status, 401);
});

test('wrong password and unknown name give the same answer', async () => {
  const s = await testServer();
  const a = await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'nope' } });
  const b = await s.call('POST', '/auth/login', { body: { username: 'nobody', password: 'nope' } });
  assert.equal(a.status, 401);
  assert.deepEqual(a.body, b.body);
});

test('too many wrong passwords are slowed down, per address and name', async () => {
  const s = await testServer({ loginAttemptsPerMinute: 2 });
  const wrong = () => s.call('POST', '/auth/login', { body: { username: 'admin', password: 'nope' } });
  assert.equal((await wrong()).status, 401);
  assert.equal((await wrong()).status, 401);
  assert.equal((await wrong()).status, 429);
  s.clock.now += 61_000;
  assert.equal((await wrong()).status, 401);
});

test('the token is not stored, only its hash', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const rows = s.services.db.all<Record<string, unknown>>('SELECT * FROM tokens');
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(token));
});

test('a sign-in ends when unused for the configured time, and use extends it', async () => {
  const s = await testServer({ tokenIdleMs: 10 * 86_400_000, tokenMaxMs: 0 });
  const token = await s.login('admin', 'first-password');
  s.clock.now += 9 * 86_400_000;
  assert.equal((await s.call('GET', '/auth/me', { token })).status, 200);
  s.clock.now += 9 * 86_400_000;
  assert.equal((await s.call('GET', '/auth/me', { token })).status, 200);
  s.clock.now += 11 * 86_400_000;
  assert.equal((await s.call('GET', '/auth/me', { token })).status, 401);
});

test('a generated first password must be changed before anything else', async () => {
  const s = await testServer({ adminPassword: '' });
  // ensureFirstAdmin already ran in the helper; reset to get a known temporary password.
  const { temporaryPassword } = await s.services.accounts.resetPasswordByName('admin');
  const token = await s.login('admin', temporaryPassword);

  assert.equal((await s.call('GET', '/auth/me', { token })).body.mustChangePassword, true);
  const blocked = await s.call('GET', '/users', { token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, 'password_change_required');

  assert.equal((await s.call('POST', '/auth/password', { token, body: { password: 'short' } })).status, 400);
  assert.equal((await s.call('POST', '/auth/password', { token, body: { password: 'long enough now' } })).status, 200);
  assert.equal((await s.call('GET', '/users', { token })).status, 200);
});

test('changing the password needs the current one and ends other sign-ins', async () => {
  const s = await testServer();
  const here = await s.login('admin', 'first-password');
  const elsewhere = await s.login('admin', 'first-password');

  const wrong = await s.call('POST', '/auth/password', { token: here, body: { current: 'nope', password: 'new-password-1' } });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, 'wrong_password');
  assert.equal((await s.call('GET', '/auth/me', { token: here })).status, 200);
  const ok = await s.call('POST', '/auth/password', { token: here, body: { current: 'first-password', password: 'new-password-1' } });
  assert.equal(ok.status, 200);

  assert.equal((await s.call('GET', '/auth/me', { token: here })).status, 200);
  assert.equal((await s.call('GET', '/auth/me', { token: elsewhere })).status, 401);
  assert.ok(await s.login('admin', 'new-password-1'));
});

test('devices: list them, sign one out, not someone else\'s', async () => {
  const s = await testServer();
  const a = await s.login('admin', 'first-password');
  await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password', device: 'Kitchen', kind: 'tv' } });
  const list = (await s.call('GET', '/auth/devices', { token: a })).body;
  assert.equal(list.length, 2);
  assert.equal(list.filter((d: { current: boolean }) => d.current).length, 1);
  const kitchen = list.find((d: { name: string }) => d.name === 'Kitchen');
  assert.equal(kitchen.kind, 'tv');
  assert.equal((await s.call('DELETE', `/auth/devices/${kitchen.id}`, { token: a })).status, 200);
  assert.equal((await s.call('DELETE', `/auth/devices/${kitchen.id}`, { token: a })).status, 404);
  assert.equal((await s.call('GET', '/auth/devices', { token: a })).body.length, 1);
});

test('admins manage accounts; users cannot', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');

  const made = await s.call('POST', '/users', { token: admin, body: { name: 'sam' } });
  assert.equal(made.status, 200);
  assert.equal(made.body.user.role, 'user');
  assert.equal(made.body.user.mustChangePassword, true);
  assert.equal((await s.call('POST', '/users', { token: admin, body: { name: 'SAM' } })).status, 409);
  assert.equal((await s.call('POST', '/users', { token: admin, body: { name: 'has space' } })).status, 400);

  const sam = await s.login('sam', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: sam, body: { password: 'sams-own-password' } });
  const refused = await s.call('GET', '/users', { token: sam });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'admin_only');

  const reset = await s.call('POST', `/users/${made.body.user.id}/reset-password`, { token: admin });
  assert.equal(reset.status, 200);
  assert.equal((await s.call('GET', '/auth/me', { token: sam })).status, 401);
  assert.ok(await s.login('sam', reset.body.temporaryPassword));

  assert.equal((await s.call('DELETE', `/users/${made.body.user.id}`, { token: admin })).status, 200);
  assert.equal(s.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tokens WHERE user_id = ?', made.body.user.id)!.n, 0);
  assert.equal((await s.call('GET', '/users', { token: admin })).body.length, 1);
});

test('the last admin cannot be removed or demoted', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');
  const me = (await s.call('GET', '/auth/me', { token: admin })).body;
  const demote = await s.call('PUT', `/users/${me.id}/role`, { token: admin, body: { role: 'user' } });
  assert.equal(demote.status, 403);
  assert.equal(demote.body.error, 'last_admin');
  assert.equal((await s.call('DELETE', `/users/${me.id}`, { token: admin })).status, 403);
});

test('every route in the contract refuses callers it should refuse', async () => {
  const s = await testServer();
  for (const route of Object.values(routes)) {
    if (route.access === 'public') continue;
    const path = route.path.replace(/:\w+/g, 'x');
    const res = await s.call(route.method, path, { body: {} });
    assert.equal(res.status, 401, `${route.id} without a token`);
  }
});

test('unknown routes and bad input answer in the error shape', async () => {
  const s = await testServer();
  const missing = await s.call('GET', '/nope');
  assert.deepEqual([missing.status, missing.body.error], [404, 'not_found']);
  const bad = await s.call('POST', '/auth/login', { body: { username: 'admin' } });
  assert.deepEqual([bad.status, bad.body.error], [400, 'bad_request']);
});

test('the OpenAPI document lists every route', async () => {
  const s = await testServer();
  const doc = (await s.call('GET', '/openapi.json')).body;
  const ids = Object.values(doc.paths).flatMap((p) => Object.values(p as object).map((o) => o.operationId));
  for (const route of Object.values(routes)) assert.ok(ids.includes(route.id), route.id);
});

test('an account changes its own name and signs in with it; an admin renames anyone; a taken name is refused', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');
  await s.call('POST', '/users', { token: admin, body: { name: 'sam' } });

  const renamed = await s.call('PUT', '/auth/name', { token: admin, body: { name: 'lukasbaxter' } });
  assert.deepEqual([renamed.status, renamed.body.name, renamed.body.role], [200, 'lukasbaxter', 'admin']);
  // The sign-in it was made with still works, and the new name signs in; the old one does not.
  assert.equal((await s.call('GET', '/auth/me', { token: admin })).body.name, 'lukasbaxter');
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'lukasbaxter', password: 'first-password' } })).status, 200);
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password' } })).status, 401);
  // Only its capitals: fine. Someone else's name in any capitals, or one with a space: no.
  assert.equal((await s.call('PUT', '/auth/name', { token: admin, body: { name: 'LukasBaxter' } })).body.name, 'LukasBaxter');
  assert.equal((await s.call('PUT', '/auth/name', { token: admin, body: { name: 'SAM' } })).status, 409);
  assert.equal((await s.call('PUT', '/auth/name', { token: admin, body: { name: 'two words' } })).status, 400);

  const sam = (await s.call('GET', '/users', { token: admin })).body.find((u: any) => u.name === 'sam');
  assert.equal((await s.call('PUT', `/users/${sam.id}/name`, { token: admin, body: { name: 'samantha' } })).body.name, 'samantha');
  assert.equal((await s.call('PUT', `/users/${sam.id}/name`, { token: admin, body: { name: 'lukasbaxter' } })).status, 409);
  const events = (await s.call('GET', '/audit', { token: admin })).body.filter((e: any) => e.event === 'user.renamed');
  assert.equal(events.length, 3);
});
