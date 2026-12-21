import assert from 'node:assert/strict';
import test from 'node:test';
import { rangeStart } from '../src/user/plays.ts';
import { testServer } from './helpers.ts';

const DAY = 86_400_000;
// Wednesday 2026-07-15 12:00 UTC.
const NOON = Date.UTC(2026, 6, 15, 12);

async function setup() {
  const s = await testServer();
  s.clock.now = NOON;
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A'], album: 'One', title: 'Alpha', trackNo: 1, genres: ['Rock'] });
  s.music.add('A/One/02 Beta.mp3', { artists: ['A', 'B'], album: 'One', title: 'Beta', trackNo: 2, genres: ['Rock', 'Pop'] });
  s.music.add('B/Two/01 Gamma.mp3', { artists: ['B'], album: 'Two', title: 'Gamma', trackNo: 1 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const album = (title: string) => db.get<{ id: string }>('SELECT id FROM albums WHERE title = ?', title)!.id;
  const artist = (name: string) => db.get<{ id: string }>('SELECT id FROM artists WHERE name = ?', name)!.id;
  const me = (method: string, path: string, body?: unknown) => s.call(method, path, { token, body });
  const play = async (title: string, extra: object = {}) => (await me('POST', '/plays', { trackId: track(title), ...extra })).body.recorded as boolean;
  return { ...s, token, track, album, artist, me, play };
}

test('ranges start on the listener\'s own day, week and year', () => {
  assert.deepEqual(rangeStart('today', NOON, 0), { from: Date.UTC(2026, 6, 15), previousFrom: Date.UTC(2026, 6, 14) });
  // 12:00 UTC is 22:00 in Sydney (UTC+10, so -600): their day began at 14:00 UTC the day before.
  assert.equal(rangeStart('today', NOON, -600)!.from, Date.UTC(2026, 6, 14, 14));
  // 03:00 UTC on the 15th is still the 14th in New York (UTC-4, so 240).
  assert.equal(rangeStart('today', Date.UTC(2026, 6, 15, 3), 240)!.from, Date.UTC(2026, 6, 14, 4));
  assert.deepEqual(rangeStart('week', NOON, 0), { from: Date.UTC(2026, 6, 13), previousFrom: Date.UTC(2026, 6, 6) });
  // A Sunday belongs to the week that began the Monday before.
  assert.equal(rangeStart('week', Date.UTC(2026, 6, 19, 12), 0)!.from, Date.UTC(2026, 6, 13));
  assert.deepEqual(rangeStart('year', NOON, 0), { from: Date.UTC(2026, 0, 1), previousFrom: Date.UTC(2025, 0, 1) });
  assert.equal(rangeStart('4w', NOON, 0)!.from, NOON - 28 * DAY);
  assert.equal(rangeStart('all', NOON, 0), null);
});

test('a play is recorded once: the same song within a minute is the same play', async () => {
  const s = await setup();
  assert.equal(await s.play('Alpha'), true);
  s.clock.now += 30_000;
  assert.equal(await s.play('Alpha'), false);
  assert.equal(await s.play('Beta'), true);
  s.clock.now += 5 * 60_000;
  assert.equal(await s.play('Alpha'), true);
  // Sent again later by a device that was offline: still known.
  assert.equal(await s.play('Alpha', { at: NOON + 10_000 }), false);
  assert.equal(await s.play('Gamma', { at: NOON - DAY, client: 'ios' }), true);
  // A clock that runs ahead cannot put a play in the future.
  s.clock.now += 60_000;
  await s.play('Gamma', { at: s.clock.now + 30 * DAY });
  assert.equal((await s.me('POST', '/plays', { trackId: 'nope' })).status, 404);
  // A report carrying its own id is counted once, even hours apart.
  const id = '6f1c2f0e-58d4-4c53-9d0b-0d6d8a3d1a11';
  assert.equal(await s.play('Beta', { id, at: NOON - 3 * DAY, listenedMs: 170_000 }), true);
  assert.equal(await s.play('Beta', { id, at: NOON - 2 * DAY }), false);
  assert.equal((await s.me('POST', '/plays', { trackId: s.track('Beta'), id: 'not-an-id' })).status, 400);

  const history = (await s.me('GET', '/history')).body;
  assert.deepEqual(history.map((h: { track: { title: string } }) => h.track.title), ['Gamma', 'Alpha', 'Beta', 'Alpha', 'Gamma', 'Beta']);
  assert.ok(history.every((h: { at: number }) => h.at <= s.clock.now));
  assert.equal(history[4].client, 'ios');
  const page = (await s.me('GET', `/history?limit=2&before=${history[1].at}`)).body;
  assert.deepEqual(page.map((h: { track: { title: string } }) => h.track.title), ['Beta', 'Alpha']);
});

test('Home shows what was picked, only while the song belongs to it', async () => {
  const s = await setup();
  const playlist = (await s.me('POST', '/playlists', { name: 'Mix', trackIds: [s.track('Gamma')] })).body.id;
  const step = () => (s.clock.now += 5 * 60_000);

  await s.play('Alpha', { from: { kind: 'album', id: s.album('One') } }); step();
  // The album ran out and something else played on: not picked from that album.
  await s.play('Gamma', { from: { kind: 'album', id: s.album('One') } }); step();
  await s.play('Gamma', { from: { kind: 'playlist', id: playlist } }); step();
  await s.play('Alpha', { from: { kind: 'playlist', id: playlist } }); step();
  await s.play('Beta', { from: { kind: 'artist', id: s.artist('B') } }); step();
  await s.play('Alpha', { from: { kind: 'artist', id: s.artist('B') } }); step();

  const kinds = async () => (await s.me('GET', '/home')).body.recents.map((r: { kind: string; album?: { title: string }; playlist?: { name: string }; artist?: { name: string } }) =>
    `${r.kind}:${r.album?.title ?? r.playlist?.name ?? r.artist?.name}`);
  // Picked things newest first; then the albums of other recent plays.
  assert.deepEqual(await kinds(), ['artist:B', 'playlist:Mix', 'album:One', 'album:Two']);

  // One song chosen by itself counts as its album, and moves it to the front.
  await s.play('Gamma', { picked: true });
  assert.deepEqual(await kinds(), ['album:Two', 'artist:B', 'playlist:Mix', 'album:One']);

  await s.me('DELETE', `/playlists/${playlist}`);
  assert.deepEqual(await kinds(), ['album:Two', 'artist:B', 'album:One']);
});

test('Home: most played in the last four weeks, and the newest albums', async () => {
  const s = await setup();
  await s.play('Beta', { at: NOON - 40 * DAY });
  await s.play('Beta', { at: NOON - 41 * DAY });
  await s.play('Beta', { at: NOON - 42 * DAY });
  await s.play('Alpha', { at: NOON - 2 * DAY });
  await s.play('Alpha', { at: NOON - DAY });
  await s.play('Gamma');
  const home = (await s.me('GET', '/home')).body;
  assert.deepEqual(home.topTracks.map((t: { plays: number; track: { title: string } }) => [t.track.title, t.plays]), [['Alpha', 2], ['Gamma', 1]]);
  assert.deepEqual(home.newestAlbums.map((a: { title: string }) => a.title).sort(), ['One', 'Two']);
  // Nothing was picked, so the shortcuts are the albums last played.
  assert.deepEqual(home.recents.map((r: { album: { title: string } }) => r.album.title), ['Two', 'One']);
});

test('listening statistics for a range, with the range before it', async () => {
  const s = await setup();
  // This week (Monday the 13th on): Alpha twice, Beta once. Last week: Gamma once.
  await s.play('Alpha', { at: Date.UTC(2026, 6, 13, 9) });
  await s.play('Alpha', { at: Date.UTC(2026, 6, 14, 9) });
  await s.play('Beta', { at: Date.UTC(2026, 6, 14, 21, 30) });
  await s.play('Gamma', { at: Date.UTC(2026, 6, 8, 9) });

  const week = (await s.me('GET', '/history/stats?range=week')).body;
  assert.deepEqual(
    [week.streams, week.minutes, week.daysStreamed, week.uniqueTracks, week.uniqueArtists, week.uniqueAlbums, week.total],
    [3, 9, 2, 2, 2, 1, 4],
  );
  assert.deepEqual(week.previous, { streams: 1, minutes: 3, daysStreamed: 1, uniqueTracks: 1, uniqueArtists: 1, uniqueAlbums: 1 });
  assert.deepEqual(week.topTracks.map((t: { count: number; seconds: number; track: { title: string } }) => [t.track.title, t.count, t.seconds]), [['Alpha', 2, 360], ['Beta', 1, 180]]);
  assert.deepEqual(week.topArtists.map((a: { count: number; artist: { name: string } }) => [a.artist.name, a.count]), [['A', 3], ['B', 1]]);
  assert.deepEqual(week.topAlbums.map((a: { count: number; album: { title: string } }) => [a.album.title, a.count]), [['One', 3]]);
  assert.deepEqual(week.topGenres, [{ name: 'Rock', count: 3 }, { name: 'Pop', count: 1 }]);
  assert.deepEqual(week.perDay, [{ day: '2026-07-13', count: 1, minutes: 3 }, { day: '2026-07-14', count: 2, minutes: 6 }]);
  assert.equal(week.byHour[9], 2);
  assert.equal(week.byHour[21], 1);
  assert.equal(week.byHourSeconds[9], 360);

  // In Sydney (UTC+10) the 21:30 play is at 07:30 on the 15th.
  const sydney = (await s.me('GET', '/history/stats?range=week&tzOffset=-600')).body;
  assert.deepEqual(sydney.perDay.map((d: { day: string }) => d.day), ['2026-07-13', '2026-07-14', '2026-07-15']);
  assert.equal(sydney.byHour[7], 1);

  const all = (await s.me('GET', '/history/stats?range=all')).body;
  assert.deepEqual([all.streams, all.previous], [4, null]);
  const today = (await s.me('GET', '/history/stats?range=today')).body;
  // Yesterday, the 14th, had two.
  assert.deepEqual([today.streams, today.previous.streams], [0, 2]);
  assert.equal((await s.me('GET', '/history/stats?range=decade')).status, 400);
});

test('top songs of a year, once the year has ten different songs', async () => {
  const s = await setup();
  for (let i = 0; i < 12; i++) s.music.add(`C/Many/${i}.mp3`, { artists: ['C'], album: 'Many', title: `Song ${i}`, trackNo: i + 1 });
  await s.services.scanner.scan();
  for (let i = 0; i < 12; i++) await s.play(`Song ${i}`, { at: Date.UTC(2025, 3, 1 + i) });
  await s.play('Song 3', { at: Date.UTC(2025, 8, 1) });
  await s.play('Song 3', { at: Date.UTC(2025, 9, 1) });
  await s.play('Song 5', { at: Date.UTC(2025, 9, 2) });
  // 2026 has too few songs for a list.
  await s.play('Alpha');
  // New Year's Eve 23:30 in New York is already 2026 in UTC, but 2025 to the listener.
  await s.play('Beta', { at: Date.UTC(2026, 0, 1, 4, 30) });

  const years = (await s.me('GET', '/top-songs')).body;
  assert.deepEqual(years.map((y: { year: number; songs: number; plays: number; top: { title: string } }) => [y.year, y.songs, y.plays, y.top.title]), [[2025, 12, 15, 'Song 3']]);
  assert.equal((await s.me('GET', '/top-songs?tzOffset=300')).body[0].songs, 13);

  const top = (await s.me('GET', '/top-songs/2025')).body;
  assert.equal(top.length, 12);
  assert.deepEqual(top.slice(0, 2).map((t: { plays: number; track: { title: string } }) => [t.track.title, t.plays]), [['Song 3', 3], ['Song 5', 2]]);
  assert.equal((await s.me('GET', '/top-songs/2025?tzOffset=300')).body.length, 13);
  assert.equal((await s.me('GET', '/top-songs/12')).status, 400);
});

test('settings: keys are set and removed one by one, and belong to the account', async () => {
  const s = await setup();
  assert.deepEqual((await s.me('GET', '/prefs')).body, {});
  assert.deepEqual((await s.me('PATCH', '/prefs', { theme: 'dark', quality: { wifi: 'alac' } })).body, { theme: 'dark', quality: { wifi: 'alac' } });
  assert.deepEqual((await s.me('PATCH', '/prefs', { theme: null, crossfade: 4 })).body, { quality: { wifi: 'alac' }, crossfade: 4 });
  assert.deepEqual((await s.me('GET', '/prefs')).body, { quality: { wifi: 'alac' }, crossfade: 4 });
  assert.equal((await s.me('PATCH', '/prefs', { big: 'x'.repeat(70_000) })).status, 400);
  assert.equal((await s.me('PATCH', '/prefs', [1, 2])).status, 400);

  const made = await s.me('POST', '/users', { name: 'guest' });
  const other = await s.login('guest', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: other, body: { password: 'guest-password-1' } });
  assert.deepEqual((await s.call('GET', '/prefs', { token: other })).body, {});
  assert.deepEqual((await s.call('GET', '/history', { token: other })).body, []);
});
