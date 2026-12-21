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
