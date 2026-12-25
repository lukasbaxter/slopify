import assert from 'node:assert/strict';
import test from 'node:test';
import sounbarr from '../../plugins/sounbarr/plugin.ts';
import { pace } from '../../plugins/sounbarr/http.ts';
import { offers, searchWords } from '../../plugins/sounbarr/match.ts';
import { Work } from '../../plugins/sounbarr/work.ts';
import type { Host } from '../src/plugins/api.ts';
import { testServer } from './helpers.ts';

pace.factor = 0;

const TRACKS = ['Airbag', 'Lucky', 'I'].map((title, i) => ({ title, duration: (200 + i * 10) * 1000, absoluteTrackNumber: i + 1, trackNumber: String(i + 1), mediumNumber: 1 }));
const files = (folder: string, ext = 'flac', more = {}) => TRACKS.map((t, i) => ({ filename: `${folder}\\0${i + 1} - ${t.title}.${ext}`, size: 1000, length: 200 + i * 10, ...more }));
const peer = (username: string, list: object[], more = {}) => ({ username, hasFreeUploadSlot: true, queueLength: 0, uploadSpeed: 100, files: list, ...more }) as any;

test('which files are the album: every track, one peer, the best format first', () => {
  const album = { title: 'OK' };
  const pick = (answers: any[], formats = ['flac', 'mp3-320'], not: string[] = []) => offers(answers, album, TRACKS, formats, not).map((o) => `${o.username} ${o.format}`);
  const slow = peer('slow', files('a\\OK'), { hasFreeUploadSlot: false });
  const quick = peer('quick', files('b\\OK'));
  const mp3 = peer('mp3', files('c\\OK', 'mp3', { bitRate: 320 }));
  assert.deepEqual(pick([mp3, slow, quick]), ['quick flac', 'slow flac', 'mp3 mp3-320']);
  assert.deepEqual(pick([mp3, slow, quick], ['mp3-320']), ['mp3 mp3-320']);
  assert.deepEqual(pick([quick, slow], undefined, ['quick']), ['slow flac']);
  assert.deepEqual(pick([peer('part', files('d\\OK').slice(1))]), [], 'a track short');
  assert.deepEqual(pick([peer('locked', files('d\\OK', 'flac', { isLocked: true }))]), []);
  assert.deepEqual(pick([peer('low', files('d\\OK', 'mp3', { bitRate: 128 }))], ['mp3-320', 'mp3']), []);
  assert.deepEqual(pick([peer('odd', files('d\\OK (Sped Up)'))]), []);
  assert.deepEqual(pick([peer('other', files('d\\OK', 'flac', { length: 400 }))]), [], 'the same titles, other recordings');
  // Two folders of one peer are not one album, unless it is on two discs.
  const split = peer('discs', [...files('x\\OK\\CD1').slice(0, 2), ...files('x\\OK\\CD2').slice(2)]);
  assert.deepEqual(pick([split]), []);
  const two = TRACKS.map((t, i) => ({ ...t, mediumNumber: i < 2 ? 1 : 2 }));
  assert.deepEqual(offers([split], album, two, ['flac'])[0]!.files.map((f) => f.disc).sort(), [1, 1, 2]);
  assert.equal(searchWords('AC/DC', "Who Made Who?"), 'AC DC Who Made Who');
  assert.equal(searchWords('Various Artists', 'Drive (OST)'), 'Drive OST');
});

/** A pretend Lidarr and slskd, as far as the plugin asks them. */
function stack() {
  const s = {
    wanted: [7], files: 0, result: 'successful', transfer: 'InProgress', sees: ['/downloads', '/music'], loggedIn: true, version: '0.26.2',
    peers: [peer('ann', files('m\\OK')), peer('bob', files('n\\OK'))], asked: [] as any[], calls: [] as string[], batches: [] as any[], commands: [] as any[], added: [] as any[], title: 'OK', songs: TRACKS as any[], inLidarr: false, readonly: false,
  };
  const artist = { id: 3, artistName: 'Radiohead', foreignArtistId: 'mb-a', path: '/music/Radiohead' };
  const album = () => ({ id: 7, title: s.title, releaseDate: '1997-05-21T00:00:00Z', monitored: true, foreignAlbumId: 'mb', artistId: 3, artist, statistics: { trackFileCount: s.files, trackCount: 3, totalTrackCount: 3 } });
  const reply = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  const fetch = async (url: string, init: any) => {
    const u = new URL(url);
    const at = `${init.method} ${u.pathname}`;
    s.calls.push(at);
    if (init.headers['x-api-key'] !== (u.hostname === 'lidarr' ? 'lkey' : 'skey')) return reply({}, 401);
    const body = init.body && JSON.parse(init.body);
    if (at === 'GET /api/v1/system/status') return reply({ version: '3.1.6' });
    if (at === 'GET /api/v1/rootfolder') return reply([{ path: '/music/', accessible: true, defaultQualityProfileId: 2, defaultMetadataProfileId: 5 }]);
    if (at === 'GET /api/v1/qualityprofile' || at === 'GET /api/v1/metadataprofile') return reply([{ id: 1, name: 'Any' }]);
    if (at === 'GET /api/v1/wanted/missing') return reply({ page: 1, totalRecords: s.wanted.length, records: s.files ? [] : s.wanted.map(album) });
    if (at === 'GET /api/v1/queue') return reply({ records: [] });
    if (at === 'GET /api/v1/album/7') return reply(album());
    if (at === 'GET /api/v1/track') return reply(s.songs);
    if (at === 'GET /api/v1/album/lookup') return reply([{ ...album(), id: s.inLidarr ? 7 : 0 }]);
    if (at === 'POST /api/v1/album') { s.added.push(body); s.inLidarr = true; return reply(album(), 201); }
    if (at === 'GET /api/v1/filesystem') return reply({ directories: [...s.sees, ...s.batches.map((b) => `/downloads/${b.options.destination}`)].map((path) => ({ path: `${path}/` })) });
    if (at === 'GET /api/v1/manualimport') return reply([{ rejections: [{ reason: 'Has missing tracks' }] }]);
    if (at === 'POST /api/v1/command') { s.commands.push(body); if (s.result === 'successful') s.files = 3; return reply({ id: 40, status: 'queued' }, 201); }
    if (at === 'GET /api/v1/command/40') return reply({ id: 40, status: 'completed', result: s.result });
    if (at === 'GET /api/v0/application') return reply({ version: { current: s.version }, server: { isLoggedIn: s.loggedIn, username: 'me' }, shares: { files: 0 } });
    if (at === 'POST /api/v0/searches') { s.asked.push(body.searchText); return reply({ id: 'q' }); }
    if (at === 'GET /api/v0/searches/q') return reply({ isComplete: true });
    if (at === 'GET /api/v0/searches/q/responses') return reply(s.peers);
    if (at.startsWith('DELETE /api/v0/searches/0000')) return reply(null, s.readonly ? 403 : 404);
    if (at === 'PUT /api/v1/album/monitor') return reply({});
    if (at === 'DELETE /api/v0/searches/q') return reply(null, 204);
    if (at === 'POST /api/v0/transfers/downloads/batches') { s.batches.push(body); return reply({ batch: { id: `b${s.batches.length}` }, failures: [] }, 201); }
    const batch = /^GET \/api\/v0\/transfers\/downloads\/batches\/b(\d+)$/.exec(at);
    if (batch) return reply({ transfers: s.batches[Number(batch[1]) - 1].files.map((f: any, i: number) => ({ id: String(i), ...f, state: s.transfer, bytesTransferred: s.transfer.includes('Succeeded') ? f.size : 500 })) });
    if (at.startsWith('DELETE /api/v0/transfers/downloads/')) return reply(null, 204);
    return reply({ message: 'no such path' }, 404);
  };
  return { s, fetch };
}

/** The plugin's host without a server: settings, what it keeps, and the folders it asked to be scanned. */
function pretendHost(fetch: (url: string, init: any) => Promise<Response>, values: Record<string, unknown> = {}) {
  const kept = new Map<string, string>();
  const scans: string[][] = [];
  const all: Record<string, unknown> = { auto: true, lidarrKey: 'lkey', slskdKey: 'skey', ...values };
  const host = {
    setting: (key: string) => all[key] ?? (sounbarr.settings.find((x) => x.key === key) as any).default ?? '',
    keep: (key: string, value?: string | null) => { if (value === null) kept.delete(key); else if (value !== undefined) kept.set(key, value); return kept.get(key) ?? null; },
    log: () => {},
    scan: async (folders: string[]) => { scans.push(folders); return 3; },
    fetch: async (url: string, init: any) => { const r = await fetch(url, init); return { status: r.status, text: () => r.text() }; },
  } as unknown as Host;
  return { host, scans };
}

test('from wanted to in the library: searched, downloaded, imported by Lidarr, looked at by Slopify', async () => {
  const { s, fetch } = stack();
  const { host, scans } = pretendHost(fetch);
  const work = new Work(host);
  await work.round();
  assert.deepEqual(s.asked, ['Radiohead OK']);
  assert.equal(s.batches[0].username, 'ann');
  assert.match(s.batches[0].options.destination, /^sounbarr\/7-\w+\/Radiohead - OK \(1997\)$/);
  await work.round();
  assert.match((await work.lines())[0]!, /downloading, 50% \(flac, from ann\)/);
  s.transfer = 'Completed, Succeeded';
  await work.round(); // all in
  assert.equal(s.commands.length, 0, 'a round is left for slskd to move the files');
  await work.round(); // handed to Lidarr
  assert.deepEqual(s.commands, [{ name: 'DownloadedAlbumsScan', path: `/downloads/${s.batches[0].options.destination}`, importMode: 'Move' }]);
  await work.round(); // imported
  assert.deepEqual(scans, [['Radiohead']]);
  assert.match((await work.lines()).join('\n'), /^Nothing on the way[\s\S]*just now: Radiohead – OK is in the library$/);
  assert.equal(s.asked.length, 1, 'not searched again');
});

test('a peer that fails is not asked again; an import Lidarr refuses says why, and the album rests', async () => {
  const { s, fetch } = stack();
  const { host } = pretendHost(fetch);
  const work = new Work(host);
  await work.round();
  s.transfer = 'Completed, Errored';
  await work.round(); // ann failed, bob is asked in the same round
  assert.deepEqual(s.batches.map((b) => b.username), ['ann', 'bob']);
  s.transfer = 'Completed, Succeeded';
  s.result = 'unsuccessful';
  for (let i = 0; i < 3; i++) await work.round();
  // Not fetched a second time from someone else: it rests, and the next rounds leave it alone.
  assert.match((await work.lines()).join('\n'), /Lidarr would not import it \(Has missing tracks\)\. The files are still in \/downloads\/sounbarr\/.*Looked for again in 7 days/);
  assert.equal(s.batches.length, 2);
  const searches = s.asked.length;
  await work.round();
  assert.equal(s.asked.length, searches);
  // Asked for by hand, it is looked for again at once.
  work.ask(7);
  await work.round();
  assert.equal(s.asked.length, searches + 1);
});

test('Lidarr or slskd away: the album keeps its place; with "auto" off only what was asked for is fetched', async () => {
  const { s, fetch } = stack();
  let away = true;
  const { host } = pretendHost(async (url, init) => { if (away && url.includes('slskd')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); return fetch(url, init); }, { auto: false });
  const work = new Work(host);
  await work.round();
  assert.equal(s.calls.length, 0);
  work.ask(7);
  await assert.rejects(work.round(), /slskd cannot be reached at http:\/\/slskd:5030: no machine or container of that name/);
  assert.match((await work.lines())[0]!, /^✗ Stopped: slskd cannot be reached/);
  away = false;
  // An slskd that is too old or not signed in is no reason to put the album aside either.
  s.version = '0.25.1';
  await assert.rejects(work.round(), /0\.26 or newer is needed/);
  s.version = '0.26.2'; s.loggedIn = false;
  await assert.rejects(work.round(), /not signed in/);
  s.loggedIn = true;
  await work.round();
  assert.equal(s.batches.length, 1);
  assert.equal(work.problem, null);
});

test('an album asked for does not wait for a free place; a shorter name is tried; a new artist gets time', async () => {
  const { s, fetch } = stack();
  const { host } = pretendHost(fetch, { atOnce: 1 });
  const work = new Work(host);
  s.title = 'OK (Deluxe Edition)';
  s.songs = [];
  await work.round();
  assert.equal(s.asked.length, 0, 'Lidarr has no songs of it yet');
  s.songs = TRACKS;
  const all = s.peers;
  s.peers = [];
  await work.round();
  assert.deepEqual(s.asked, ['Radiohead OK Deluxe Edition', 'Radiohead OK']);
  s.peers = all;
  host.keep('work', JSON.stringify({ jobs: { 8: { name: 'x', peer: 'p', format: 'flac', had: 0, batches: ['b1'], folder: 'f', bytes: 0, movedAt: Date.now(), percent: 0 } } }));
  s.batches.push({ files: [{ filename: 'x', size: 9 }], options: { destination: 'f' } });
  await work.round();
  assert.equal(s.batches.length, 1, 'no room for what comes by itself');
  work.ask(7);
  await work.round();
  assert.equal(s.batches.length, 2);
});

test('through the server: off at first, set up by an admin, the check names what is wrong, an album can be asked for', async () => {
  const { s, fetch } = stack();
  const server = await testServer({}, { pluginFetch: fetch as any });
  const token = await server.login('admin', 'first-password');
  await server.services.plugins.add(sounbarr, true);
  const me = (method: string, p: string, body?: unknown) => server.call(method, p, { token, body });
  const act = async (id: string, values = {}) => (await me('POST', `/plugins/sounbarr/actions/${id}`, { values })).body;
  assert.equal((await me('GET', '/plugins')).body[0].enabled, false);
  assert.match((await act('check')).message, /Fill in the API key of Lidarr[\s\S]*Fill in the API key of slskd/);
  await me('PUT', '/plugins/sounbarr', { values: { lidarrKey: 'lkey', slskdKey: 'wrong', downloads: '/elsewhere' } });
  const wrong = await act('check');
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /✓ Lidarr files music in \/music[\s\S]*✗ Lidarr does not see a folder "\/elsewhere"[\s\S]*✗ slskd did not accept the API key/);
  await me('PUT', '/plugins/sounbarr', { values: { slskdKey: 'skey', downloads: '/downloads/' } });
  s.readonly = true;
  assert.match((await act('check')).message, /✗ slskd knows the API key[\s\S]*readwrite/);
  s.readonly = false;
  const right = await act('check');
  assert.equal(right.ok, true, right.message);
  assert.match(right.message, /wants 1 albums: none is fetched until[\s\S]*shares no files[\s\S]*All set/);

  // All of that before it was switched on; the rest only after.
  assert.equal((await me('POST', '/plugins/sounbarr/actions/status', { values: {} })).status, 400);
  await me('PUT', '/plugins/sounbarr', { enabled: true });
  assert.match((await act('request', { artist: 'radiohead', album: 'Nope' })).message, /no album of exactly that name[\s\S]*Radiohead – OK/);
  assert.equal((await act('request', { artist: 'radiohead', album: 'ok' })).ok, true);
  assert.deepEqual([s.added[0].monitored, s.added[0].artist.rootFolderPath, s.added[0].artist.monitorNewItems, s.added[0].artist.qualityProfileId], [true, '/music/', 'none', 2]);
  assert.match((await act('request', { artist: 'radiohead', album: 'ok' })).message, /is in line already/);
  assert.match((await act('status')).message, /1 asked for/);
  s.files = 3;
  assert.match((await act('request', { artist: 'radiohead', album: 'ok' })).message, /You have Radiohead – OK already/);
  server.services.plugins.stop();
});
