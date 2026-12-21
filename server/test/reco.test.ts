import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeRadio, baseTitle } from '../src/reco/mixer.ts';
import { testServer } from './helpers.ts';

const phone = { id: 'phone-1', name: 'Phone', kind: 'phone', canPlay: true };

/**
 * A small library with a shape: Band and Rocker play rock, Friend plays rock
 * and sang one song with Band, Jazzer plays jazz, and Loner has no tags.
 */
async function setup() {
  let x = 11;
  const random = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const s = await testServer({}, { random });
  const add = (artist: string, album: string, titles: string[], genres: string[], artists = [artist]) =>
    titles.forEach((title, i) => s.music.add(`${artist}/${album}/${String(i + 1).padStart(2, '0')} ${title}.mp3`, { artists, albumArtist: artist, album, title, trackNo: i + 1, genres }));
  add('Band', 'LP', ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'], ['Rock']);
  add('Band', 'Extras', ['b1 (karaoke)', 'b2 - Live'], ['Rock']);
  add('Band', 'Duets', ['duet'], ['Rock'], ['Band', 'Friend']);
  add('Friend', 'Hello', ['f1', 'f2', 'f3', 'f4'], ['Rock']);
  add('Rocker', 'Loud', ['r1', 'r2', 'r3', 'r4', 'r5'], ['Rock']);
  add('Jazzer', 'Smooth', ['j1', 'j2', 'j3', 'j4', 'j5'], ['Jazz']);
  add('Loner', 'Alone', ['l1', 'l2', 'l3'], []);
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const artist = (name: string) => db.get<{ id: string }>('SELECT id FROM artists WHERE name = ?', name)!.id;
  const album = (title: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', title)!.id;
  const names = (ids: string[]) => ids.map((id) => db.get<{ name: string }>('SELECT name FROM artists WHERE id = ?', id)!.name);
  const titles = (ids: string[]) => ids.map((id) => db.get<{ title: string }>('SELECT title FROM tracks WHERE id = ?', id)!.title);
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await s.call(method, path, { token, ...(body !== undefined && { body }), headers: { 'x-device-id': phone.id } });
    assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const report = (entryId: string | null, positionMs = 0, playing = true) =>
    ok('POST', '/session/report', { device: phone, entryId, positionMs, playing });
  await report(null, 0, false);
  const me = db.get<{ id: string }>('SELECT id FROM users')!.id;
  return { ...s, token, me, track, artist, album, names, titles, ok, report, mixer: s.services.mixer };
}

test('song titles compare without what is in brackets or after a dash', () => {
  assert.equal(baseTitle('Song (Live at Home) [Remastered]'), 'song');
  assert.equal(baseTitle('Song - 2011 Remaster'), 'song');
  assert.equal(baseTitle('(Intro)'), '(intro)', 'nothing left: the title as it is');
});

test('artists that go together: sung together first, then the same genres; never an unrelated one', async () => {
  const s = await setup();
  const related = s.names(s.mixer.related(s.artist('Band')));
  assert.equal(related[0], 'Friend');
  assert.deepEqual([...related].sort(), ['Friend', 'Rocker']);
  assert.deepEqual(s.names(s.mixer.related(s.artist('Jazzer'))), []);
  assert.deepEqual(s.names(s.mixer.related(s.artist('Loner'))), []);
});

test('what follows a song: the same artist and artists that go with it; no hidden song, no odd version, nothing already queued', async () => {
  const s = await setup();
  await s.ok('PUT', `/hidden/tracks/${s.track('b3')}`);
  const exclude = new Set([s.track('b1'), s.track('b2')]);
  const picked = s.titles(s.mixer.continueFrom(s.me, [s.track('b1')], 10, exclude));
  assert.equal(picked.length, 10);
  for (const gone of ['b1', 'b2', 'b3', 'b1 (karaoke)']) assert.equal(picked.includes(gone), false, `${gone} in ${picked}`);
  assert.equal(picked.some((t) => t.startsWith('j')), false, `jazz after rock: ${picked}`);
  assert.equal(new Set(picked).size, 10);
  // No artist takes over while there is enough else: six songs here are two each by three artists.
  const six = s.titles(s.mixer.continueFrom(s.me, [s.track('b1')], 6, exclude));
  const perArtist = new Map<string, number>();
  for (const t of six) perArtist.set(t === 'duet' ? 'b' : t[0]!, (perArtist.get(t === 'duet' ? 'b' : t[0]!) ?? 0) + 1);
  assert.deepEqual([...perArtist.values()], [2, 2, 2], String(six));

  // After the untagged loner there is nothing that goes with it: anything will do, the loner's own first.
  const after = s.titles(s.mixer.continueFrom(s.me, [s.track('l1')], 5, new Set([s.track('l1')])));
  assert.equal(after.length, 5);
  assert.ok(after.includes('l2') && after.includes('l3'), String(after));
});

test('autoplay: when the queue is about to run out, more is lined up; a setting turns it off', async () => {
  const s = await setup();
  let session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('b1')] } });
  assert.equal(session.current.track.title, 'b1');
  assert.equal(session.length, 26);
  assert.ok(session.upNext.every((e: any) => e.origin === 'autoplay'));
  assert.equal(session.upNext.some((e: any) => e.track.title === 'b1'), false);
  assert.deepEqual(session.context, { kind: 'tracks', id: null, name: null });

  // Hiding a song takes what the server lined up of it out again.
  const doomed = session.upNext[3];
  await s.ok('PUT', `/hidden/tracks/${doomed.track.id}`);
  session = await s.ok('GET', '/session');
  assert.equal(session.upNext.some((e: any) => e.track.id === doomed.track.id), false);
  assert.deepEqual(Object.keys(await s.ok('GET', '/hidden/tracks/ids')), [doomed.track.id]);
  await s.ok('DELETE', `/hidden/tracks/${doomed.track.id}`);
  assert.deepEqual(await s.ok('GET', '/hidden/tracks/ids'), {});
  assert.equal((await s.call('PUT', '/hidden/tracks/nope', { token: s.token })).status, 404);

  // A whole album has enough coming; more arrives as its end gets near (the device plays on by itself).
  session = await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.album('Loud') } });
  assert.equal(session.length, 5);
  session = await s.report(session.upNext[3].id);
  assert.equal(session.current.track.title, 'r5');
  assert.ok(session.length > 5);
  assert.equal(session.upNext[0].origin, 'autoplay');
  // What plays by itself does not count as picked for Home.

  // Repeat means the queue never runs out.
  await s.ok('POST', '/session/repeat', { repeat: 'all' });
  session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('j1')] } });
  assert.equal(session.length, 1);
  await s.ok('POST', '/session/repeat', { repeat: 'off' });

  await s.ok('PATCH', '/prefs', { autoplay: false });
  session = await s.ok('POST', '/session/play', { source: { kind: 'tracks', ids: [s.track('j1')] } });
  assert.equal(session.length, 1);
});

test('Shuffle All keeps going: more of the library is lined up, never a hidden song', async () => {
  const s = await setup();
  await s.ok('PUT', `/hidden/tracks/${s.track('j1')}`);
  let session = await s.ok('POST', '/session/play', { source: { kind: 'library' } });
  const total = s.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks')!.n;
  assert.equal(session.length, total - 1);
  const whole = await s.ok('GET', '/session/queue?limit=500');
  assert.equal(whole.items.some((e: any) => e.track.title === 'j1'), false);
  // Near the end the library has nothing new left here; in a real one more would come, as "context", not autoplay.
  session = await s.report(whole.items.at(-1).id);
  assert.equal(session.upNext.some((e: any) => e.origin === 'autoplay'), false);
});

test('smart shuffle mixes a recommendation in after every third song, and takes them out when turned off', async () => {
  const s = await setup();
  await s.ok('PATCH', '/prefs', { autoplay: false });
  await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.album('LP') } });
  let session = await s.ok('POST', '/session/shuffle', { shuffle: 'smart' });
  assert.equal(session.shuffle, 'smart');
  const origins = session.upNext.map((e: any) => e.origin);
  assert.deepEqual(origins, ['context', 'context', 'context', 'recommended', 'context', 'context', 'context', 'recommended', 'context']);
  const mixedIn = session.upNext.filter((e: any) => e.origin === 'recommended').map((e: any) => e.track.title);
  assert.equal(mixedIn.some((t: string) => /^b[1-8]$/.test(t)), false, 'not what is in the queue already');

  session = await s.ok('POST', '/session/shuffle', { shuffle: 'on' });
  assert.equal(session.shuffle, 'on');
  assert.equal(session.upNext.some((e: any) => e.origin === 'recommended'), false);
  assert.equal(session.length, 8);

  // Still smart for the next thing played with shuffle.
  await s.ok('POST', '/session/shuffle', { shuffle: 'smart' });
  session = await s.ok('POST', '/session/play', { source: { kind: 'album', id: s.album('LP') }, shuffle: true });
  assert.equal(session.shuffle, 'smart');
  assert.ok(session.upNext.some((e: any) => e.origin === 'recommended'));
  session = await s.ok('POST', '/session/shuffle', { shuffle: 'off' });
  assert.deepEqual([session.shuffle, session.length], ['off', 8]);
  assert.deepEqual((await s.ok('GET', '/session/queue')).items.map((e: any) => e.track.title), ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8']);
});

test('radio: a station around an artist, a song, an album, a playlist; the same for a day', async () => {
  const s = await setup();
  await s.ok('PUT', `/hidden/tracks/${s.track('r1')}`);
  const station = await s.ok('GET', `/radio/artist/${s.artist('Band')}`);
  assert.equal(station.name, 'Band');
  const list = station.tracks.map((t: any) => t.title);
  assert.equal(list[0][0], 'b', 'one of the artist\'s own opens');
  assert.equal(list.includes('r1'), false);
  assert.equal(list.includes('b1 (karaoke)'), false);
  assert.equal(new Set(list).size, list.length);
  const artists = station.tracks.map((t: any) => t.artists[0].name);
  artists.forEach((a: string, i: number) => assert.notEqual(a, artists[i + 1], `${a} twice running at ${i}: ${artists}`));
  assert.ok(artists.includes('Friend') && artists.includes('Rocker'));
  // The station's own artist comes round again and again; nobody else more than three times.
  for (const other of ['Friend', 'Rocker', 'Jazzer', 'Loner']) assert.ok(artists.filter((a: string) => a === other).length <= 3);
  assert.ok(artists.filter((a: string) => a === 'Band').length >= 4, String(artists));

  // The same again today; a new one tomorrow or when asked for.
  assert.deepEqual((await s.ok('GET', `/radio/artist/${s.artist('Band')}`)).tracks.map((t: any) => t.title), list);
  await s.ok('PUT', `/hidden/tracks/${station.tracks[2].id}`);
  const without = (await s.ok('GET', `/radio/artist/${s.artist('Band')}`)).tracks.map((t: any) => t.title);
  assert.deepEqual(without, list.filter((_: string, i: number) => i !== 2), 'a song hidden since is left out');
  const fresh = (await s.ok('GET', `/radio/artist/${s.artist('Band')}?fresh=1`)).tracks.map((t: any) => t.title);
  assert.notDeepEqual(fresh, without);
  s.clock.now += 25 * 3_600_000;
  assert.equal((await s.ok('GET', `/radio/artist/${s.artist('Band')}`)).tracks.length > 0, true);

  // From a song: that song first.
  const fromSong = await s.ok('GET', `/radio/track/${s.track('j2')}`);
  assert.deepEqual([fromSong.name, fromSong.tracks[0].title], ['j2', 'j2']);
  // From an album: one of its songs first, then not the album again but what goes with it.
  const fromAlbum = await s.ok('GET', `/radio/album/${s.album('Loud')}`);
  assert.equal(fromAlbum.name, 'Loud');
  assert.equal(fromAlbum.tracks[0].title[0], 'r');
  assert.equal(fromAlbum.tracks.slice(1).some((t: any) => t.title[0] === 'r'), false);
  // From a playlist of one's own.
  const mine = await s.ok('POST', '/playlists', { name: 'Mine', trackIds: [s.track('f1'), s.track('f2')] });
  assert.equal((await s.ok('GET', `/radio/playlist/${mine.id}`)).name, 'Mine');

  assert.equal((await s.call('GET', '/radio/artist/nope', { token: s.token })).status, 404);
  assert.equal((await s.call('GET', '/radio/playlist/nope', { token: s.token })).status, 404);
  assert.equal((await s.call('GET', '/radio/planet/x', { token: s.token })).status, 400);
});

test('playing a station: it is the context, and it is not shuffled on top', async () => {
  const s = await setup();
  await s.ok('POST', '/session/shuffle', { shuffle: 'on' });
  const station = await s.ok('GET', `/radio/track/${s.track('b1')}`);
  const session = await s.ok('POST', '/session/play', { source: { kind: 'radio', seed: { kind: 'track', id: s.track('b1') } } });
  assert.deepEqual(session.context, { kind: 'radio', id: `track:${s.track('b1')}`, name: 'b1' });
  assert.equal(session.shuffle, 'off');
  assert.equal(session.current.track.title, 'b1');
  assert.deepEqual(session.upNext.slice(0, 5).map((e: any) => e.track.id), station.tracks.slice(1, 6).map((t: any) => t.id));
});

test('putting a station in order: own artist every few places, nobody twice running, a cap on the others, stop short rather than break a rule', () => {
  const song = (id: string, artistId: string, title = id) => ({ id, artistId, title });
  const own = ['o1', 'o2', 'o3', 'o4'].map((id) => song(id, 'A'));
  const others = [...['x1', 'x2', 'x3', 'x4', 'x5'].map((id) => song(id, 'X')), ...['y1', 'y2', 'y3'].map((id) => song(id, 'Y')), song('z1', 'Z'), song('z1-live', 'Z', 'z1 (Live)')];
  const order = arrangeRadio(song('lead', 'A'), own, others, { every: 4, perArtist: 3, size: 50 });
  assert.deepEqual(order.slice(0, 5), ['lead', 'x1', 'y1', 'x2', 'o1']);
  assert.equal(order.filter((id) => id.startsWith('x')).length, 3, 'at most three by another artist');
  assert.equal(order.includes('z1-live'), false, 'one version of a song');
  assert.ok(order.length < 50);
  const by = (id: string) => (id.startsWith('o') || id === 'lead' ? 'A' : id[0]);
  order.forEach((id, i) => assert.notEqual(by(id), order[i + 1] && by(order[i + 1]!), `${order}`));
});

test('recommended under a playlist: what goes with it, never what is in it, others each time', async () => {
  const s = await setup();
  const list = await s.ok('POST', '/playlists', { name: 'Rock', trackIds: [s.track('b1'), s.track('b2'), s.track('f1')] });
  const seen = new Set<string>();
  const rounds: string[][] = [];
  for (let i = 0; i < 3; i++) {
    const picks = (await s.ok('GET', `/playlists/${list.id}/recommended?limit=4`)).map((t: any) => t.title);
    assert.equal(picks.length, 4);
    for (const title of picks) {
      assert.ok(!['b1', 'b2', 'f1', 'b1 (karaoke)', 'b2 - Live'].includes(title), `${title} is in the playlist already, or is another version of what is`);
      assert.ok(!seen.has(title), `${title} was suggested before`);
      seen.add(title);
    }
    rounds.push(picks);
  }
  // Rock goes with rock: the first suggestions are not jazz.
  assert.ok(!rounds[0]!.some((t) => t.startsWith('j')), rounds[0]!.join());
  // When everything has been suggested, it starts over instead of running dry.
  for (let i = 0; i < 8; i++) assert.equal((await s.ok('GET', `/playlists/${list.id}/recommended?limit=4`)).length, 4);

  // An empty playlist goes by what was played last; someone else's playlist is not found.
  const empty = await s.ok('POST', '/playlists', { name: 'New' });
  assert.equal((await s.ok('GET', `/playlists/${empty.id}/recommended?limit=3`)).length, 3);
  assert.equal((await s.call('GET', '/playlists/nope/recommended', { token: s.token })).status, 404);
});
