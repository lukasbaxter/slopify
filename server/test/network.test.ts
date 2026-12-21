import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { testServer } from './helpers.ts';

const OUTSIDE = '203.0.113.9';

async function setup(config = {}) {
  const s = await testServer(config);
  const token = await s.login('admin', 'first-password');
  /** A request as it arrives: from an address, with headers. */
  const ask = (method: string, p: string, o: { from?: string; headers?: Record<string, string>; body?: unknown; token?: string | null } = {}) =>
    s.app.inject({
      method: method as 'GET', url: `/api/v1${p}`, remoteAddress: o.from ?? '127.0.0.1',
      headers: { ...(o.token !== null && { authorization: `Bearer ${o.token ?? token}` }), ...o.headers },
      ...(o.body !== undefined && { payload: o.body as object }),
    });
  return { ...s, token, ask };
}

test('what the server is, and what it can do', async () => {
  const s = await setup({ serverName: 'Music at home', sharing: false });
  const server = (await s.ask('GET', '/server')).json();
  assert.deepEqual([server.name, server.license], ['Music at home', 'AGPL-3.0-or-later']);
  assert.match(server.id, /^[0-9a-f]{32}$/);
  assert.equal((await s.ask('GET', '/server')).json().id, server.id);
  const can = (await s.ask('GET', '/capabilities')).json();
  assert.ok(can.features.includes('downloads') && !can.features.includes('sharing.public-links'));
  assert.equal((await s.ask('GET', '/server', { token: null })).statusCode, 401);
});

test('behind a trusted proxy the caller is who the proxy says; without trust, the proxy itself', async () => {
  const s = await setup({ trustedProxies: '172.20.0.0/16' });
  const through = { from: '172.20.0.1', headers: { 'x-forwarded-for': `10.1.1.1, ${OUTSIDE}`, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'music.example.org' } };
  const seen = (await s.ask('GET', '/admin/connection-check', through)).json();
  assert.deepEqual([seen.peer, seen.client, seen.https, seen.warnings], ['172.20.0.1', OUTSIDE, true, []]);

  // The proxy sent nothing usable: unknown, and said so.
  const blank = (await s.ask('GET', '/admin/connection-check', { from: '172.20.0.1' })).json();
  assert.deepEqual([blank.client, blank.warnings.map((w: any) => w.code)], [null, ['client_unknown']]);

  // A proxy nobody named: its header is ignored, and the admin is told why everyone looks the same.
  const untrusted = await setup();
  const other = (await untrusted.ask('GET', '/admin/connection-check', through)).json();
  assert.deepEqual([other.client, other.https, other.warnings.map((w: any) => w.code)], ['172.20.0.1', false, ['proxy_not_trusted']]);

  // The admin names the proxy in the dashboard: it holds from the next request, without a restart.
  assert.deepEqual((await untrusted.ask('GET', '/admin/trusted-proxies')).json(), { proxies: '', hops: 1, header: 'x-forwarded-for' });
  const refused = await untrusted.ask('PUT', '/admin/trusted-proxies', { body: { proxies: '172.20.0.0/16, nonsense' } });
  assert.deepEqual([refused.statusCode, refused.json().message], [400, '"nonsense" is not an address or a network']);
  assert.deepEqual((await untrusted.ask('PUT', '/admin/trusted-proxies', { body: { proxies: ' 172.20.0.0/16  10.9.9.9 ' } })).json(), { proxies: '172.20.0.0/16, 10.9.9.9', hops: 1, header: 'x-forwarded-for' });
  const now = (await untrusted.ask('GET', '/admin/connection-check', through)).json();
  assert.deepEqual([now.client, now.https, now.warnings], [OUTSIDE, true, []]);
  const real = (await untrusted.ask('PUT', '/admin/trusted-proxies', { body: { header: 'x-real-ip' } })).json();
  assert.deepEqual([real.proxies, real.header], ['172.20.0.0/16, 10.9.9.9', 'x-real-ip']);
  assert.equal((await untrusted.ask('GET', '/admin/connection-check', { from: '172.20.0.1', headers: { 'x-real-ip': '203.0.113.50' } })).json().client, '203.0.113.50');

  const addresses = (await s.ask('GET', '/server/addresses')).json();
  assert.deepEqual(addresses.public, ['https://music.example.org']);
  // ... not from a host name the caller made up without the proxy, nor from an address in digits.
  await s.ask('GET', '/server', { from: OUTSIDE, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example.com' } });
  await s.ask('GET', '/server', { ...through, headers: { ...through.headers, 'x-forwarded-host': '198.51.100.1' } });
  assert.deepEqual((await s.ask('GET', '/server/addresses')).json().public, ['https://music.example.org']);
});

test('an app can check that the address at home is really its server, but only from at home', async () => {
  const s = await setup({ lanUrl: 'http://192.168.1.20:8096', publicUrl: 'https://music.example.org' });
  const me = (await s.ask('GET', '/auth/me')).json();
  const addresses = (await s.ask('GET', '/server/addresses')).json();
  assert.deepEqual([addresses.lan, addresses.public], ['http://192.168.1.20:8096', ['https://music.example.org']]);
  const nonce = crypto.randomBytes(16).toString('hex');
  const answer = await s.ask('GET', `/server/proof?u=${me.id}&n=${nonce}`, { from: '192.168.1.50', token: null });
  assert.equal(answer.json().proof, crypto.createHmac('sha256', Buffer.from(addresses.key, 'hex')).update(nonce).digest('hex'));
  assert.equal(answer.headers['cache-control'], 'no-store');
  // Asked from the internet, there is no such thing.
  assert.equal((await s.ask('GET', `/server/proof?u=${me.id}&n=${nonce}`, { from: OUTSIDE, token: null })).statusCode, 404);
  assert.equal((await s.ask('GET', `/server/proof?u=${me.id}&n=short`, { from: '192.168.1.50', token: null })).statusCode, 400);
});

test('callers who are not signed in may ask only so often; pictures and health are not counted', async () => {
  const s = await setup({ publicRequestsPerMinute: 5 });
  const login = () => s.ask('POST', '/auth/login', { from: OUTSIDE, token: null, body: { username: 'nobody', password: 'x' } });
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await login()).statusCode);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429]);
  assert.equal((await s.ask('GET', '/health', { from: OUTSIDE, token: null })).statusCode, 200);
  assert.equal((await s.ask('GET', `/art/${'0'.repeat(64)}`, { from: OUTSIDE, token: null })).statusCode, 404);
  // Someone else is not affected, and a minute later it is over.
  assert.equal((await s.ask('POST', '/auth/login', { from: '198.51.100.77', token: null, body: { username: 'nobody', password: 'x' } })).statusCode, 401);
  s.clock.now += 61_000;
  assert.equal((await login()).statusCode, 401);
});

test('an address that keeps failing to sign in is blocked until an admin lifts it; never one on the home network', async () => {
  const s = await setup({ loginBlockAfter: 3, loginBlockMinutes: 10 });
  const fail = (from: string) => s.ask('POST', '/auth/login', { from, token: null, body: { username: 'admin', password: 'wrong-guess' } });
  assert.deepEqual([(await fail(OUTSIDE)).statusCode, (await fail(OUTSIDE)).statusCode, (await fail(OUTSIDE)).statusCode], [401, 401, 401]);
  // From now on: nothing, whatever is asked, even with the right password.
  const blocked = await s.ask('POST', '/auth/login', { from: OUTSIDE, token: null, body: { username: 'admin', password: 'first-password' } });
  assert.deepEqual([blocked.statusCode, blocked.json().error], [403, 'blocked']);
  assert.equal((await s.ask('GET', '/health', { from: OUTSIDE, token: null })).statusCode, 403);
  // Failures spread out over time do not add up; at home nobody is ever blocked.
  for (let i = 0; i < 4; i++) {
    assert.equal((await fail('198.51.100.5')).statusCode, 401);
    s.clock.now += 6 * 60_000;
  }
  for (let i = 0; i < 6; i++) assert.equal((await fail('192.168.1.50')).statusCode, 401);

  const list = (await s.ask('GET', '/admin/blocked')).json();
  assert.deepEqual(list.map((b: any) => b.address), [OUTSIDE]);
  assert.match(list[0].reason, /3 failed sign-ins in 10 minutes \(last as "admin"\)/);
  assert.equal((await s.ask('DELETE', `/admin/blocked/${OUTSIDE}`)).statusCode, 200);
  assert.equal((await s.ask('DELETE', `/admin/blocked/${OUTSIDE}`)).statusCode, 404);
  assert.equal((await s.ask('POST', '/auth/login', { from: OUTSIDE, token: null, body: { username: 'admin', password: 'first-password' } })).statusCode, 200);
  const events = (await s.ask('GET', '/audit')).json().map((e: any) => e.event);
  assert.ok(events.includes('address.blocked') && events.includes('address.unblocked'));
});

test('a problem report reaches the admin', async () => {
  const s = await setup();
  assert.equal((await s.ask('POST', '/reports', { body: { message: '   ' } })).statusCode, 400);
  const sent = await s.ask('POST', '/reports', { body: { message: ' It stopped playing ', logs: ['a', 'b'], info: { app: 'ios 1.0' } }, headers: { 'user-agent': 'Slopify/1.0 (iPhone)' } });
  assert.equal(sent.statusCode, 200);
  s.clock.now += 1000;
  await s.ask('POST', '/reports', { body: { message: 'big', info: { blob: 'x'.repeat(20_000) } } });
  const reports = (await s.ask('GET', '/admin/reports')).json();
  assert.deepEqual(reports.map((r: any) => [r.user, r.message, r.logs, r.info, r.device]).reverse(), [
    ['admin', 'It stopped playing', ['a', 'b'], { app: 'ios 1.0' }, 'Slopify/1.0 (iPhone)'],
    ['admin', 'big', [], { truncated: true }, 'lightMyRequest'],
  ]);
  assert.equal((await s.ask('DELETE', `/admin/reports/${sent.json().id}`)).statusCode, 200);
  assert.equal((await s.ask('GET', '/admin/reports')).json().length, 1);
  // Ten an hour.
  let last = 0;
  for (let i = 0; i < 10; i++) last = (await s.ask('POST', '/reports', { body: { message: 'again' } })).statusCode;
  assert.equal(last, 429);
});

test('an admin blocks and unblocks by hand, names addresses that are never blocked, and sets or switches off the automatic blocking', async () => {
  const s = await setup({ loginBlockAfter: 3, loginBlockMinutes: 10 });
  const fail = (from: string) => s.ask('POST', '/auth/login', { from, token: null, body: { username: 'admin', password: 'wrong-guess' } });
  const health = async (from: string) => (await s.ask('GET', '/health', { from, token: null })).statusCode;
  assert.deepEqual((await s.ask('GET', '/admin/blocking')).json(), { auto: true, attempts: 3, minutes: 10 });

  // By hand: any address, with a reason; not something that is no address, and not the one you are at.
  const made = await s.ask('POST', '/admin/blocked', { body: { address: ' 203.0.113.9 ', reason: 'port scanner' } });
  assert.deepEqual([made.statusCode, made.json().address, made.json().reason], [200, '203.0.113.9', 'port scanner']);
  assert.equal(await health('203.0.113.9'), 403);
  assert.equal((await s.ask('POST', '/admin/blocked', { body: { address: 'not an address' } })).statusCode, 400);
  const own = await s.ask('POST', '/admin/blocked', { from: '198.51.100.77', body: { address: '198.51.100.77' } });
  assert.deepEqual([own.statusCode, own.json().error], [400, 'own_address']);
  assert.equal((await s.ask('POST', '/admin/blocked', { body: { address: '192.168.1.60' } })).json().reason, 'Blocked by an admin');
  assert.equal(await health('192.168.1.60'), 403);

  // Never blocked: failures do not count, and a block already on it is lifted.
  assert.equal((await s.ask('POST', '/admin/allowed', { body: { address: '203.0.113.9', note: 'the office' } })).statusCode, 200);
  assert.equal(await health('203.0.113.9'), 200);
  for (let i = 0; i < 6; i++) assert.equal((await fail('203.0.113.9')).statusCode, 401);
  assert.deepEqual((await s.ask('GET', '/admin/allowed')).json().map((a: any) => [a.address, a.note]), [['203.0.113.9', 'the office']]);
  assert.deepEqual((await s.ask('GET', '/admin/blocked')).json().map((b: any) => b.address), ['192.168.1.60']);
  // Off the list again: it is counted like any other.
  assert.equal((await s.ask('DELETE', '/admin/allowed/203.0.113.9')).statusCode, 200);
  assert.equal((await s.ask('DELETE', '/admin/allowed/203.0.113.9')).statusCode, 404);

  // More attempts allowed; then switched off altogether. Blocks made by hand still hold.
  assert.deepEqual((await s.ask('PUT', '/admin/blocking', { body: { attempts: 5 } })).json(), { auto: true, attempts: 5, minutes: 10 });
  for (let i = 0; i < 4; i++) assert.equal((await fail('203.0.113.20')).statusCode, 401);
  assert.equal(await health('203.0.113.20'), 200);
  await fail('203.0.113.20');
  assert.equal(await health('203.0.113.20'), 403);
  assert.equal((await s.ask('PUT', '/admin/blocking', { body: { auto: false } })).json().auto, false);
  for (let i = 0; i < 8; i++) assert.equal((await fail('203.0.113.21')).statusCode, 401);
  assert.equal(await health('203.0.113.21'), 200);
  assert.equal(await health('192.168.1.60'), 403);
  assert.equal((await s.ask('PUT', '/admin/blocking', { body: { attempts: 1 } })).statusCode, 400);

  const events = (await s.ask('GET', '/audit')).json().map((e: any) => e.event);
  for (const e of ['address.blocked', 'address.allowed', 'address.disallowed', 'blocking.changed']) assert.ok(events.includes(e), e);
});
