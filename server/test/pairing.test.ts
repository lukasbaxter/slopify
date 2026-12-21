import assert from 'node:assert/strict';
import test from 'node:test';
import { testServer } from './helpers.ts';

test('a signed-in device shows a code, and another signs in with it, once', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const finish = (code: string) => s.call('POST', '/auth/pair/finish', { body: { code, device: 'Living room TV', kind: 'tv' } });

  assert.equal((await s.call('POST', '/auth/pair')).status, 401);
  const first = (await s.call('POST', '/auth/pair', { token })).body;
  assert.match(first.code, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(first.expiresAt, s.clock.now + 5 * 60_000);
  // Asking again ends the code before.
  const second = (await s.call('POST', '/auth/pair', { token })).body;
  assert.equal((await finish(first.code)).status, 401);

  // Typed in small letters and without the dash: the same code.
  const paired = await finish(second.code.toLowerCase().replace('-', ''));
  assert.deepEqual([paired.status, paired.body.user.name], [200, 'admin']);
  assert.equal((await finish(second.code)).status, 401, 'a code works once');
  const devices = (await s.call('GET', '/auth/devices', { token: paired.body.token })).body;
  assert.deepEqual(devices.find((d: any) => d.current).name, 'Living room TV');

  // Too late.
  const late = (await s.call('POST', '/auth/pair', { token })).body;
  s.clock.now += 5 * 60_000 + 1;
  assert.equal((await finish(late.code)).status, 401);
  const events = (await s.call('GET', '/audit', { token })).body.map((e: any) => e.event);
  assert.ok(events.includes('login.paired') && events.includes('login.failed'));
});

test('quick connect: a new device shows digits, a signed-in one approves them, and the new one is in', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const tv = (await s.call('POST', '/auth/quick-connect', { body: { device: 'Living room TV', kind: 'tv' } })).body;
  assert.match(tv.code, /^\d{6}$/);
  assert.equal(tv.expiresAt, s.clock.now + 10 * 60_000);
  const ask = (secret = tv.secret) => s.call('POST', '/auth/quick-connect/finish', { body: { secret } });
  // Nobody said yes yet.
  assert.deepEqual((await ask()).body, { approved: false });

  // On the phone: the digits say which device, and only a signed-in person may look or approve.
  assert.equal((await s.call('POST', `/auth/quick-connect/${tv.code}/approve`)).status, 401);
  assert.deepEqual((await s.call('GET', `/auth/quick-connect/${tv.code}`, { token })).body, { device: 'Living room TV', kind: 'tv', address: '127.0.0.1' });
  const wrong = tv.code === '000000' ? '111111' : '000000';
  assert.equal((await s.call('POST', `/auth/quick-connect/${wrong}/approve`, { token })).status, 404);
  assert.deepEqual((await ask()).body, { approved: false });
  assert.equal((await s.call('POST', `/auth/quick-connect/${tv.code.slice(0, 3)} ${tv.code.slice(3)}/approve`, { token })).status, 200);

  // The TV asks again and is signed in, once. Knowing the digits is not enough: it takes the secret.
  assert.equal((await ask('x'.repeat(43))).status, 404);
  const done = await ask();
  assert.deepEqual([done.body.approved, done.body.user.name], [true, 'admin']);
  const devices = (await s.call('GET', '/auth/devices', { token: done.body.token })).body;
  assert.deepEqual([devices.find((d: any) => d.current).name, devices.find((d: any) => d.current).kind], ['Living room TV', 'tv']);
  assert.equal((await ask()).status, 404);
  assert.equal((await s.call('POST', `/auth/quick-connect/${tv.code}/approve`, { token })).status, 404, 'approved digits cannot be approved again');

  // Not approved in time: gone.
  const late = (await s.call('POST', '/auth/quick-connect')).body;
  s.clock.now += 10 * 60_000 + 1;
  assert.equal((await s.call('POST', `/auth/quick-connect/${late.code}/approve`, { token })).status, 404);
  assert.equal((await ask(late.secret)).status, 404);
  // Guessing digits is slowed down.
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await s.call('GET', '/auth/quick-connect/123123', { token })).status;
  assert.equal(last, 429);
});
