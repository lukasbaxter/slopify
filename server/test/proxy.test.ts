import assert from 'node:assert/strict';
import test from 'node:test';
import { clientAddress, isPrivate, parseNetworks, plainAddress, viaHttps, type ProxySettings } from '../src/core/proxy.ts';

const settings = (proxies: string, hops = 1, header: ProxySettings['header'] = 'x-forwarded-for'): ProxySettings => ({ proxies: parseNetworks(proxies), hops, header });

test('addresses are read in the forms they come in', () => {
  assert.equal(plainAddress('::ffff:192.168.1.5'), '192.168.1.5');
  assert.equal(plainAddress('[2001:DB8::1]:443'), '2001:db8::1');
  assert.equal(plainAddress('fe80::1%eth0'), 'fe80::1');
  assert.equal(plainAddress('203.0.113.9:5123'), '203.0.113.9');
  for (const bad of ['', 'unknown', 'example.org', '1.2.3', '1.2.3.4.5', '<script>']) assert.equal(plainAddress(bad), null, bad);
  assert.throws(() => parseNetworks('10.0.0.0/33'));
  assert.throws(() => parseNetworks('proxy.local'));
  assert.ok(isPrivate('192.168.4.4') && isPrivate('100.100.1.1') && isPrivate('::1') && isPrivate('fd12::1'));
  assert.ok(!isPrivate('8.8.8.8') && !isPrivate('2001:db8::1') && !isPrivate('172.32.0.1'));
});

test('without a trusted proxy the connection is the caller, whatever headers say', () => {
  const none = settings('');
  assert.equal(clientAddress('203.0.113.9', { 'x-forwarded-for': '10.0.0.1' }, none), '203.0.113.9');
  assert.equal(clientAddress('::ffff:203.0.113.9', {}, none), '203.0.113.9');
  // A proxy is named, but this request does not come from it.
  assert.equal(clientAddress('203.0.113.9', { 'x-forwarded-for': '10.0.0.1' }, settings('172.20.0.1')), '203.0.113.9');
  assert.equal(clientAddress(undefined, {}, none), null);
});

test('behind a trusted proxy the header says who it is; what the caller wrote into it is not believed', () => {
  const one = settings('172.20.0.0/16');
  assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': '198.51.100.7' }, one), '198.51.100.7');
  // The caller sent "x-forwarded-for: 10.0.0.1" themselves; the proxy added the address it saw.
  assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': '10.0.0.1, 198.51.100.7' }, one), '198.51.100.7');
  assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': ['10.0.0.1', '198.51.100.7'] }, one), '198.51.100.7');
  // Nothing usable: unknown, not the proxy's own address.
  for (const header of [undefined, '', 'unknown', '198.51.100.7, nonsense']) {
    assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': header }, one), null, String(header));
  }
  // Two proxies in a row need two hops.
  const chain = { 'x-forwarded-for': '198.51.100.7, 172.20.0.9' };
  assert.equal(clientAddress('172.20.0.1', chain, one), null);
  assert.equal(clientAddress('172.20.0.1', chain, settings('172.20.0.0/16', 2)), '198.51.100.7');
  assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': '172.20.0.8, 172.20.0.9' }, settings('172.20.0.0/16', 5)), null);
});

test('another header can be the one to believe; https is known from the proxy', () => {
  const cf = settings('172.20.0.1', 1, 'cf-connecting-ip');
  assert.equal(clientAddress('172.20.0.1', { 'cf-connecting-ip': '2001:db8::7', 'x-forwarded-for': '10.9.9.9' }, cf), '2001:db8::7');
  assert.equal(clientAddress('172.20.0.1', { 'x-forwarded-for': '10.9.9.9' }, cf), null);
  assert.equal(viaHttps('172.20.0.1', false, { 'x-forwarded-proto': 'https' }, cf), true);
  assert.equal(viaHttps('203.0.113.9', false, { 'x-forwarded-proto': 'https' }, cf), false);
  assert.equal(viaHttps('203.0.113.9', true, {}, cf), true);
});
