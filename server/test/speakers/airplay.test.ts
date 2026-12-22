import assert from 'node:assert/strict';
import test from 'node:test';
import { airplayConfig, cliArgs, findBinary, supportsAirPlay2 } from '../../../plugins/speakers/airplay.ts';
import type { Speaker } from '../../../plugins/speakers/types.ts';

// Only what is worked out here is tested: the streaming itself is done by
// the cliairplay program, which the tests do not have.
const value = (args: string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const base: Speaker = { id: 'airplay:aabbccddeeff', kind: 'airplay', name: 'Study', model: 'AudioAccessory5,1', host: '192.0.2.50', port: 7000 };

test('AirPlay: AirPlay 2 is read from the features bits', () => {
  assert.equal(supportsAirPlay2({ features: '0x4A7FCA00,0xBC354BD0' }), true); // bit 38
  assert.equal(supportsAirPlay2({ features: '0x445F8A00,0x10000' }), true); // bit 48
  assert.equal(supportsAirPlay2({ ft: '0x444F8A00' }), false);
  assert.equal(supportsAirPlay2({}), false);
  assert.equal(supportsAirPlay2(undefined), false);
});

test('AirPlay: an AirPlay 2 device is streamed to by name and host, with its TXT record and the pairing key', () => {
  airplayConfig.dacp = 'ABCDEF0123456789';
  const d: Speaker = { ...base, airplay: { port: 7000, host: 'Study.local', txt: { features: '0x4A7FCA00,0xBC354BD0', deviceid: 'AA:BB:CC:DD:EE:FF' } }, raop: null };
  const key = 'a'.repeat(192);
  const args = cliArgs(d, '/tmp/pipe', key, 'secret');
  assert.deepEqual([value(args, '--protocol'), value(args, '--dacp'), value(args, '--port'), value(args, '--name'), value(args, '--hostname')], ['airplay2', 'ABCDEF0123456789', '7000', 'Study', 'Study.local']);
  assert.deepEqual([value(args, '--auth'), value(args, '--password'), value(args, '--cmdpipe'), args.at(-1)], [key, 'secret', '/tmp/pipe', '192.0.2.50']);
  assert.ok(value(args, '--txt')!.includes('deviceid=AA:BB:CC:DD:EE:FF'));
  assert.equal(value(cliArgs(d, '/tmp/pipe', 'too-short'), '--auth'), undefined); // not a pairing key
});

test('AirPlay: an older (RAOP) receiver gets its own port and stream settings, and no song details unless it takes them', () => {
  const d: Speaker = { ...base, airplay: null, raop: { port: 5000, name: 'AABBCCDDEEFF@Study', txt: { et: '0,1', cn: '0,1', am: 'AirPort10,115' } } };
  const args = cliArgs(d, '/tmp/pipe', null);
  assert.deepEqual([value(args, '--protocol'), value(args, '--port'), value(args, '--udn'), value(args, '--et'), value(args, '--am'), value(args, '--md')], ['auto', '5000', 'AABBCCDDEEFF@Study', '0,1', 'AirPort10,115', '']);
  assert.equal(args.includes('--auth'), false);
  d.raop!.txt.md = '0,1,2';
  assert.equal(value(cliArgs(d, '/tmp/pipe', null), '--md'), '0,1,2');
});

test('AirPlay: the program is used where it was said to be, and nowhere means AirPlay is off', (t) => {
  const path = process.env.PATH;
  const set = process.env.CLIAIRPLAY;
  t.after(() => { process.env.PATH = path; if (set) process.env.CLIAIRPLAY = set; });
  delete process.env.CLIAIRPLAY;
  process.env.PATH = '/nonexistent';
  assert.equal(findBinary('/nonexistent/cliairplay'), null);
  assert.equal(findBinary(process.execPath), process.execPath);
});
