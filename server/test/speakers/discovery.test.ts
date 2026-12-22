import assert from 'node:assert/strict';
import test from 'node:test';
import { airplayConfig } from '../../../plugins/speakers/airplay.ts';
import { Discovery, KINDS } from '../../../plugins/speakers/discovery.ts';
import { isHomeAddress } from '../../../plugins/speakers/net.ts';
import { parseDescription, parseSsdp, RENDERER, ROKU_ST, type SsdpHit } from '../../../plugins/speakers/ssdp.ts';
import type { Speaker, SpeakerKind } from '../../../plugins/speakers/types.ts';
import { bluosUnit, listen, renderer, SONOS_DESCRIPTION } from './fakes.ts';

/** Discovery that is never started: the tests hand it what the network would have said. */
function discovery(over: { kinds?: SpeakerKind[]; manual?: string[] } = {}) {
  const changes: string[][] = [];
  const d = new Discovery({ kinds: new Set(over.kinds ?? KINDS), announcements: false, sweep: false, manual: over.manual ?? [], log: () => {} }, (list) => changes.push(list.map((x) => x.name)));
  d.search = async () => [];
  return Object.assign(d, { changes, names: () => d.list().map((x) => `${x.name} (${x.kind})`) });
}

const AVR = `<?xml version="1.0"?><root><URLBase>http://10.99.0.7:60006/</URLBase><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Den AVR (10.99.0.7)</friendlyName><manufacturer>Denon</manufacturer><modelName>AVR-X1700H</modelName><UDN>uuid:ABCD-1</UDN><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>upnp/control/renderer_dvc/AVTransport</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/renderer_dvc/RenderingControl</controlURL></service>
</serviceList></device></root>`;
const hit = (host: string, location: string, st = RENDERER): SsdpHit => ({ st, location, usn: '', server: '', host });

test('SSDP: answers and announcements are read; anything without a location is not', () => {
  const answer = 'HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLocation: http://10.99.0.7:60006/upnp/desc/aios_device/aios_device.xml\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nUSN: uuid:ABCD-1::urn:schemas-upnp-org:device:MediaRenderer:1\r\nSERVER: Linux UPnP/1.0\r\n\r\n';
  assert.deepEqual(parseSsdp(answer, '10.99.0.7'), {
    st: RENDERER, location: 'http://10.99.0.7:60006/upnp/desc/aios_device/aios_device.xml', usn: 'uuid:ABCD-1::urn:schemas-upnp-org:device:MediaRenderer:1', server: 'Linux UPnP/1.0', host: '10.99.0.7',
  });
  assert.equal(parseSsdp('NOTIFY * HTTP/1.1\r\nNT: roku:ecp\r\nLOCATION: http://10.99.0.9:8060/\r\n\r\n', '10.99.0.9')?.st, ROKU_ST);
  assert.equal(parseSsdp('HTTP/1.1 200 OK\r\nST: roku:ecp\r\n\r\n', '10.99.0.9'), null);
  assert.equal(parseSsdp('M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\nLOCATION: http://x/\r\n\r\n', '10.99.0.9'), null);
});

test('a description: a Sonos is its room and its embedded renderer; control addresses follow URLBase', () => {
  const sonos = parseDescription(SONOS_DESCRIPTION, 'http://10.99.0.20:1400/xml/device_description.xml')!;
  assert.deepEqual([sonos.name, sonos.model, sonos.sonos, sonos.udn], ['Kitchen', 'One', true, 'RINCON_1_MR']);
  assert.equal(sonos.avTransport, 'http://10.99.0.20:1400/MediaRenderer/AVTransport/Control');
  assert.equal(sonos.connectionManager, 'http://10.99.0.20:1400/MediaRenderer/ConnectionManager/Control');
  const avr = parseDescription(AVR, 'http://10.99.0.7:60006/upnp/desc/aios_device/aios_device.xml')!;
  assert.deepEqual([avr.name, avr.model, avr.manufacturer, avr.sonos], ['Den AVR', 'AVR-X1700H', 'Denon', false]);
  assert.equal(avr.avTransport, 'http://10.99.0.7:60006/upnp/control/renderer_dvc/AVTransport');
  assert.equal(avr.connectionManager, null);
  // A media server is not something to play on.
  assert.equal(parseDescription('<root><device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><friendlyName>NAS</friendlyName></device></root>', 'http://10.99.0.3/d.xml'), null);
});

test('a search: renderers and Rokus are listed by their own names, and only from where the answer came', async () => {
  const d = discovery();
  const pages: Record<string, string> = {
    'http://10.99.0.7:60006/desc.xml': AVR,
    'http://10.99.0.20:1400/xml/device_description.xml': SONOS_DESCRIPTION,
    'http://10.99.0.9:8060/query/device-info': '<device-info><udn>R-1</udn><vendor-name>Roku</vendor-name><model-name>Roku Ultra</model-name><user-device-name>Lounge Roku</user-device-name></device-info>',
    'http://10.99.0.66/desc.xml': AVR,
  };
  d.getText = async (url) => pages[url] ?? Promise.reject(new Error('no answer'));
  d.search = async () => [
    hit('10.99.0.7', 'http://10.99.0.7:60006/desc.xml'), hit('10.99.0.7', 'http://10.99.0.7:60006/desc.xml'),
    hit('10.99.0.20', 'http://10.99.0.20:1400/xml/device_description.xml'),
    hit('10.99.0.9', 'http://10.99.0.9:8060/', ROKU_ST),
    hit('10.99.0.5', 'http://10.99.0.66/desc.xml'), // points elsewhere than it came from
    hit('203.0.113.9', 'http://203.0.113.9/desc.xml'), // not a home address
  ];
  await d.ssdpSweep();
  assert.deepEqual(d.list().map((x) => [x.name, x.kind, x.model, x.host, x.port]), [
    ['Den AVR', 'upnp', 'Denon AVR-X1700H', '10.99.0.7', 60006],
    ['Kitchen', 'upnp', 'Sonos One', '10.99.0.20', 1400],
    ['Lounge Roku', 'roku', 'Roku Ultra', '10.99.0.9', 8060],
  ]);
  assert.equal(d.get('upnp:rincon_1_mr')?.sonos, true);
});

test('a search: an answer can go missing twice; the third time the speaker is taken off the list', async () => {
  const d = discovery();
  d.getText = async () => AVR;
  d.search = async () => [hit('10.99.0.7', 'http://10.99.0.7:60006/desc.xml')];
  await d.ssdpSweep();
  d.search = async () => [];
  await d.ssdpSweep();
  await d.ssdpSweep();
  assert.deepEqual(d.names(), ['Den AVR (upnp)']);
  d.search = async () => [hit('10.99.0.7', 'http://10.99.0.7:60006/desc.xml')];
  await d.ssdpSweep(); // back: the count starts over
  d.search = async () => [];
  await d.ssdpSweep();
  await d.ssdpSweep();
  assert.deepEqual(d.names(), ['Den AVR (upnp)']);
  await d.ssdpSweep();
  assert.deepEqual(d.names(), []);
  assert.deepEqual(d.changes, [['Den AVR'], []]);
});

test('announcements: Cast devices and groups, BluOS players, AirPlay receivers; never an address outside the home', (t) => {
  const d = discovery();
  const binary = airplayConfig.binary;
  t.after(() => { airplayConfig.binary = binary; });
  airplayConfig.binary = '/usr/local/bin/cliairplay';
  d.announced('googlecast', { name: 'Chromecast-abc', port: 8009, addresses: ['fe80::1', '10.99.0.40'], txt: { id: 'abc', fn: 'Den TV', md: 'Chromecast Ultra' } });
  d.announced('googlecast', { name: 'Google-Cast-Group-def', port: 32101, addresses: ['10.99.0.41'], txt: { id: 'def', fn: 'Downstairs', md: 'Google Cast Group' } });
  d.announced('musc', { name: 'Hall', port: 11000, addresses: ['10.99.0.30'] });
  d.announced('raop', { name: 'AABBCCDDEEFF@Study', port: 7000, addresses: ['10.99.0.50'], txt: { et: '0,3,5', am: 'AudioAccessory5,1' } });
  d.announced('airplay', { name: 'Study', host: 'Study.local', port: 7000, addresses: ['10.99.0.50'], txt: { deviceid: 'AA:BB:CC:DD:EE:FF', model: 'AudioAccessory5,1', features: '0x4A7FCA00,0xBC354BD0' } });
  d.announced('googlecast', { name: 'Elsewhere', port: 8009, addresses: ['203.0.113.7'], txt: { id: 'zzz', fn: 'Elsewhere' } });
  assert.deepEqual(d.list().map((x) => [x.id, x.name, x.model, x.host, x.port]), [
    ['cast:abc', 'Den TV', 'Chromecast Ultra', '10.99.0.40', 8009],
    ['cast:def', 'Downstairs', 'Google Cast Group', '10.99.0.41', 32101],
    ['bluos:10.99.0.30', 'Hall', 'BluOS', '10.99.0.30', 11000],
    ['airplay:aabbccddeeff', 'Study', 'AudioAccessory5,1', '10.99.0.50', 7000],
  ]);
  const study = d.get('airplay:aabbccddeeff')!;
  assert.deepEqual([study.raop?.name, study.airplay?.host], ['AABBCCDDEEFF@Study', 'Study.local']); // both services, one speaker
  assert.deepEqual([isHomeAddress('10.99.0.40'), isHomeAddress('192.168.1.2'), isHomeAddress('172.20.0.2'), isHomeAddress('203.0.113.7'), isHomeAddress('fe80::1'), isHomeAddress('10.0.0.1.evil.example')], [true, true, true, false, false, false]);
  // A goodbye takes it off again.
  d.left('googlecast', { name: 'Chromecast-abc', addresses: ['10.99.0.40'] });
  d.left('airplay', { name: 'Study', addresses: ['10.99.0.50'] });
  assert.deepEqual(d.names(), ['Downstairs (cast)', 'Hall (bluos)']);
});

test('AirPlay receivers are not listed without the program to play on them', (t) => {
  const d = discovery();
  const binary = airplayConfig.binary;
  t.after(() => { airplayConfig.binary = binary; });
  airplayConfig.binary = null;
  d.announced('airplay', { name: 'Study', port: 7000, addresses: ['10.99.0.50'], txt: { deviceid: 'AA:BB:CC:DD:EE:FF' } });
  assert.deepEqual(d.names(), []);
});

test('one box, one entry: the best way to drive it wins, two different players on one machine both stay, a protocol switched off is not listed', () => {
  const sp = (kind: SpeakerKind, name: string, host: string): Speaker => ({ id: `${kind}:${name}:${host}`, kind, name, model: 'x', host, port: 1 });
  const all = [
    sp('upnp', 'Den AVR', '10.99.0.7'), sp('airplay', 'Den AVR', '10.99.0.7'), // a receiver: DLNA over AirPlay
    sp('cast', 'Den TV', '10.99.0.40'), sp('upnp', 'Den TV', '10.99.0.40'), // a Google TV: Cast over DLNA
    sp('bluos', 'Hall', '10.99.0.30'), sp('airplay', 'Hall', '10.99.0.30'), sp('upnp', 'hall!', '10.99.0.30'),
    sp('upnp', 'Kodi', '10.99.0.60'), sp('airplay', 'Shairport', '10.99.0.60'), // two players, one machine
    sp('upnp', 'Hall', '10.99.0.31'), // the same name elsewhere is another speaker
  ];
  const d = discovery();
  for (const x of all) d.devices.set(x.id, x);
  assert.deepEqual(d.names(), ['Den AVR (upnp)', 'Den TV (cast)', 'Hall (bluos)', 'Hall (upnp)', 'Kodi (upnp)', 'Shairport (airplay)']);
  const noCast = discovery({ kinds: ['upnp', 'airplay'] });
  for (const x of all) noCast.devices.set(x.id, x);
  assert.deepEqual(noCast.names(), ['Den AVR (upnp)', 'Den TV (upnp)', 'Hall (upnp)', 'hall! (upnp)', 'Kodi (upnp)', 'Shairport (airplay)']);
});

test('a speaker switched off without a goodbye is taken off the list after two rounds without an answer', async () => {
  const d = discovery();
  let up = true;
  const tried: string[] = [];
  d.open = async (host, port) => { tried.push(`${host}:${port}`); return up; };
  d.announced('googlecast', { name: 'g', port: 32101, addresses: ['10.99.0.41'], txt: { id: 'def', fn: 'Downstairs' } });
  await d.sweep();
  assert.deepEqual(tried, ['10.99.0.41:32101']); // only what is known: the network itself is not tried
  up = false;
  await d.sweep();
  assert.deepEqual(d.names(), ['Downstairs (cast)']);
  await d.sweep();
  assert.deepEqual(d.names(), []);
});

test('speakers named by address: each is asked who it is, on the port given', async (t) => {
  const hall = await bluosUnit(t, 'Hall & Stairs');
  const sonos = await renderer(t);
  const bar = await listen(t, (url) => (url.pathname === '/info' ? JSON.stringify({ api: 'slopify-speaker/1', id: 'AA:BB', name: 'Soundbar', model: 'Bridge' }) : { status: 404 }));
  const tv = await listen(t, (url) => (url.pathname === '/setup/eureka_info' ? JSON.stringify({ name: 'Den TV', ssdp_udn: 'aaaa-bbbb', device_info: { model_name: 'Chromecast' } }) : { status: 404 }));
  const roku = await listen(t, (url) => (url.pathname === '/query/device-info' ? '<device-info><udn>R-1</udn><vendor-name>Roku</vendor-name><model-name>Roku Ultra</model-name><friendly-device-name>Lounge Roku</friendly-device-name></device-info>' : { status: 404 }));
  const d = discovery({ manual: [`127.0.0.1:${hall.port}`, `${sonos.base}/xml/device_description.xml`, `127.0.0.1:${bar.port}`, `127.0.0.1:${tv.port}`, `127.0.0.1:${roku.port}`, '127.0.0.1:1', 'not an address'] });
  await d.manualSweep();
  assert.deepEqual(d.list().map((x) => [x.name, x.kind, x.model, x.port, x.manual]), [
    ['Den TV', 'cast', 'Chromecast', 8009, true],
    ['Hall & Stairs', 'bluos', 'BluOS', hall.port, true],
    ['Kitchen', 'upnp', 'Sonos One', sonos.port, true],
    ['Lounge Roku', 'roku', 'Roku Ultra', roku.port, true],
    ['Soundbar', 'bridge', 'Bridge', bar.port, true],
  ]);
  assert.equal(d.get('upnp:rincon_1_mr')?.avTransport, `${sonos.base}/MediaRenderer/AVTransport/Control`);
  // One that stops answering stays for one round, then goes; the rest stay.
  hall.down = true;
  await d.manualSweep();
  assert.equal(d.list().length, 5);
  await d.manualSweep();
  assert.deepEqual(d.list().map((x) => x.name), ['Den TV', 'Kitchen', 'Lounge Roku', 'Soundbar']);
  hall.down = false;
  await d.manualSweep();
  assert.equal(d.list().length, 5);
});
