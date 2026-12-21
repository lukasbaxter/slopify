import assert from 'node:assert/strict';
import test from 'node:test';
import type { Change } from '../src/core/events.ts';
import { PNG, testServer } from './helpers.ts';

const DAY = 86_400_000;

test('a sign-in ends at its longest life even when used every day; a service never ends', async () => {
  const s = await testServer({ tokenIdleMs: 30 * DAY, tokenMaxMs: 90 * DAY });
  const phone = await s.login('admin', 'first-password');
  const service = (await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password', kind: 'service', device: 'script' } })).body.token;
  for (let day = 0; day < 89; day += 10) {
    s.clock.now += 10 * DAY;
    if (day < 80) assert.equal((await s.call('GET', '/auth/me', { token: phone })).status, 200, `day ${day + 10}`);
  }
  s.clock.now += 2 * DAY;
  assert.equal((await s.call('GET', '/auth/me', { token: phone })).status, 401);
  s.clock.now += 400 * DAY;
  assert.equal((await s.call('GET', '/auth/me', { token: service })).status, 200);
  const devices = (await s.call('GET', '/auth/devices', { token: service })).body;
  assert.deepEqual(devices.map((d: { name: string; expiresAt: number | null }) => [d.name, d.expiresAt]), [['script', null]]);
  // Nobody signs in as a household controller by themselves.
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password', kind: 'household' } })).status, 400);
});

test('an invitation makes exactly one account', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');
  const { invite, expiresAt } = (await s.call('POST', '/invites', { token: admin })).body;
  assert.equal(expiresAt, s.clock.now + 7 * DAY);
  assert.ok(!JSON.stringify(s.services.db.all('SELECT * FROM invites')).includes(invite));

  const register = (body: object) => s.call('POST', '/auth/register', { body });
  assert.equal((await register({ invite: 'wrong', username: 'sam', password: 'long enough 1' })).status, 400);
  assert.equal((await register({ invite, username: 'sam', password: 'short' })).status, 400);
  assert.equal((await register({ invite, username: 'ADMIN', password: 'long enough 1' })).status, 409);

  const made = await register({ invite, username: 'sam', password: 'long enough 1', kind: 'phone', device: "Sam's phone" });
  assert.equal(made.status, 200);
  assert.deepEqual([made.body.user.name, made.body.user.role, made.body.user.mustChangePassword], ['sam', 'user', false]);
  assert.equal((await s.call('GET', '/auth/me', { token: made.body.token })).body.name, 'sam');
  assert.equal((await register({ invite, username: 'tom', password: 'long enough 1' })).status, 400);
  assert.equal((await s.call('POST', '/invites', { token: made.body.token })).status, 403);

  const late = (await s.call('POST', '/invites', { token: admin })).body.invite;
  s.clock.now += 8 * DAY;
  assert.equal((await register({ invite: late, username: 'tom', password: 'long enough 1' })).status, 400);
});

test('guessing invitations is rate limited', async () => {
  const s = await testServer({ loginAttemptsPerMinute: 3 });
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await s.call('POST', '/auth/register', { body: { invite: `guess${i}`, username: 'x', password: 'long enough 1' } })).status);
  assert.deepEqual(statuses, [400, 400, 400, 429]);
});

test('a household sign-in: listed for its owner, replaced when asked again, removable', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');
  const made = await s.call('POST', '/users', { token: admin, body: { name: 'sam' } });
  const sam = await s.login('sam', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: sam, body: { password: 'long enough 1' } });

  const first = (await s.call('POST', `/users/${made.body.user.id}/household-token`, { token: admin })).body.token;
  assert.equal((await s.call('GET', '/auth/me', { token: first })).body.name, 'sam');
  const second = (await s.call('POST', `/users/${made.body.user.id}/household-token`, { token: admin, body: {} })).body.token;
  assert.equal((await s.call('GET', '/auth/me', { token: first })).status, 401);
  assert.equal((await s.call('GET', '/auth/me', { token: second })).status, 200);
  const other = (await s.call('POST', `/users/${made.body.user.id}/household-token`, { token: admin, body: { device: 'Kitchen panel' } })).body.token;

  const devices = (await s.call('GET', '/auth/devices', { token: sam })).body;
  const household = devices.filter((d: { kind: string }) => d.kind === 'household');
  assert.deepEqual(household.map((d: { name: string; expiresAt: null }) => [d.name, d.expiresAt]).sort(), [['Home Assistant (household)', null], ['Kitchen panel (household)', null]]);
  await s.call('DELETE', `/auth/devices/${household[0].id}`, { token: sam });
  assert.equal([(await s.call('GET', '/auth/me', { token: second })).status, (await s.call('GET', '/auth/me', { token: other })).status].sort().join(), '200,401');

  assert.equal((await s.call('POST', `/users/${made.body.user.id}/household-token`, { token: sam })).status, 403);
  assert.equal((await s.call('POST', '/users/nope/household-token', { token: admin })).status, 404);
});

test('sign out everywhere else', async () => {
  const s = await testServer();
  const here = await s.login('admin', 'first-password');
  const there = await s.login('admin', 'first-password');
  const elsewhere = await s.login('admin', 'first-password');
  assert.deepEqual((await s.call('POST', '/auth/devices/revoke-others', { token: here })).body, { revoked: 2 });
  assert.equal((await s.call('GET', '/auth/me', { token: here })).status, 200);
  assert.equal((await s.call('GET', '/auth/me', { token: there })).status, 401);
  assert.equal((await s.call('GET', '/auth/me', { token: elsewhere })).status, 401);
});

test('a profile picture', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const put = (payload: Uint8Array | string) =>
    s.app.inject({ method: 'PUT', url: '/api/v1/auth/me/avatar', headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' }, payload: Buffer.from(payload) });
  assert.equal((await s.call('GET', '/auth/me', { token })).body.avatar, null);
  const res = await put(PNG(3));
  assert.equal(res.statusCode, 200);
  const avatar = res.json().avatar;
  assert.equal((await s.app.inject({ url: `/api/v1/art/${avatar}` })).statusCode, 200);
  assert.equal((await s.call('GET', '/auth/me', { token })).body.avatar, avatar);
  assert.equal((await put('nope')).statusCode, 400);
  assert.equal((await s.call('DELETE', '/auth/me/avatar', { token })).body.avatar, null);
});

test('account changes are written down, without secrets', async () => {
  const s = await testServer();
  const admin = await s.login('admin', 'first-password');
  await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'wrong-password' } });
  const made = await s.call('POST', '/users', { token: admin, body: { name: 'sam' } });
  await s.call('PUT', `/users/${made.body.user.id}/role`, { token: admin, body: { role: 'admin' } });
  const reset = await s.call('POST', `/users/${made.body.user.id}/reset-password`, { token: admin });
  const { invite } = (await s.call('POST', '/invites', { token: admin })).body;
  await s.call('POST', '/auth/register', { body: { invite, username: 'tom', password: 'long enough 1' } });
  const household = await s.call('POST', `/users/${made.body.user.id}/household-token`, { token: admin });
  await s.call('DELETE', `/users/${made.body.user.id}`, { token: admin });

  const log = (await s.call('GET', '/audit', { token: admin })).body;
  assert.deepEqual(
    log.map((e: { event: string }) => e.event).reverse(),
    ['login.failed', 'user.created', 'user.role', 'password.reset', 'invite.created', 'user.registered', 'household-token.created', 'user.deleted'],
  );
  assert.deepEqual(log.at(-2).actor.name, 'admin');
  assert.equal(log.at(-1).target, 'admin');
  const text = JSON.stringify(s.services.db.all('SELECT * FROM audit_events'));
  for (const secret of ['wrong-password', made.body.temporaryPassword, reset.body.temporaryPassword, invite, household.body.token, admin]) {
    assert.ok(secret && !text.includes(secret));
  }
  assert.equal((await s.call('GET', `/audit?limit=2&before=${log[1].id}`, { token: admin })).body.length, 2);
  const tom = await s.login('tom', 'long enough 1');
  assert.equal((await s.call('GET', '/audit', { token: tom })).status, 403);
});

test("a change is announced to the account's other devices, and to nobody else", async () => {
  const s = await testServer();
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A'], album: 'One', title: 'Alpha' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const me = (await s.call('GET', '/auth/me', { token })).body.id;
  const track = s.services.db.get<{ id: string }>('SELECT id FROM tracks')!.id;
  const mine: Change[] = [];
  const theirs: Change[] = [];
  const stop = s.services.events.subscribe(me, (c) => mine.push(c));
  s.services.events.subscribe('someone-else', (c) => theirs.push(c));

  await s.app.inject({ method: 'PUT', url: `/api/v1/likes/tracks/${track}`, headers: { authorization: `Bearer ${token}`, 'x-change-id': 'abc' } });
  await s.call('PATCH', '/prefs', { token, body: { theme: 'dark' } });
  // Reading changes nothing, and neither does a request that failed.
  await s.call('GET', '/prefs', { token });
  await s.call('PUT', '/likes/tracks/nope', { token });
  assert.deepEqual(mine, [{ topic: 'likes', changeId: 'abc' }, { topic: 'prefs', changeId: null }]);
  assert.deepEqual(theirs, []);
  stop();
  await s.call('PATCH', '/prefs', { token, body: { theme: 'light' } });
  assert.equal(mine.length, 2);
});
