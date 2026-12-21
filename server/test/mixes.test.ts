import assert from 'node:assert/strict';
import test from 'node:test';
import { broadGenre } from '../src/library/genres.ts';
import { testServer } from './helpers.ts';

const DAY = 86_400_000;

test('a tag belongs to one broad genre', () => {
  const cases: Record<string, string> = {
    'Pop': 'Pop', 'Dance-Pop': 'Pop', 'Synth-Pop': 'Pop', 'Electropop': 'Pop', 'Easy Listening': 'Pop',
    'Pop Rap': 'Hip-Hop', 'Trap': 'Hip-Hop', 'Southern Hip Hop': 'Hip-Hop', 'Alternative Hip Hop': 'Hip-Hop', 'Dirty South': 'Hip-Hop',
    'Contemporary R&B': 'R&B', 'Alternative R&B': 'R&B', 'RnB': 'R&B',
    'Rock': 'Rock', 'Pop Rock': 'Rock', 'Hard Rock': 'Rock', 'Classic Rock': 'Rock',
    'Alternative Rock': 'Alternative', 'Indie Pop': 'Alternative', 'Post-Grunge': 'Alternative', 'Pop Punk': 'Alternative',
    'Heavy Metal': 'Metal', 'Alternative Metal': 'Metal',
    'House': 'Dance', 'Progressive House': 'Dance', 'Electro House': 'Dance', 'Dubstep': 'Dance', 'EDM': 'Dance', 'Disco': 'Dance',
    'Electronic': 'Electronic', 'Ambient': 'Electronic', 'Downtempo': 'Electronic',
    'Jazz': 'Jazz', 'Afro-Cuban Jazz': 'Jazz', 'Afrobeats': 'Afrobeats', 'Latin Pop': 'Latin', 'Reggaeton': 'Latin',
    'Dub': 'Reggae', 'Classical': 'Classical', 'Baroque': 'Classical', 'Soundtrack': 'Soundtrack', 'K-Pop': 'K-Pop',
    'Neo Soul': 'Soul & Funk', 'Funk': 'Soul & Funk', 'Blues Rock': 'Blues', 'Country': 'Country', 'Singer-Songwriter': 'Folk',
    'Comedy': 'Other', '': 'Other',
  };
  for (const [tag, genre] of Object.entries(cases)) assert.equal(broadGenre(tag), genre, tag);
});

async function setup() {
  let x = 7;
  const random = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const s = await testServer({}, { random });
  const add = (artist: string, album: string, titles: string[], genres: string[], year?: number, albumArtist = artist) =>
    titles.forEach((title, i) => s.music.add(`${albumArtist}/${album}/${String(i + 1).padStart(2, '0')} ${title}.mp3`, {
      artists: [artist], albumArtist, album, title, trackNo: i + 1, genres, ...(year && { year }),
    }));
  const songs = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  add('Band', 'LP', songs('b', 12), ['Rock', 'Hard Rock'], 1984);
  add('Band', 'Odd', ['b1 (Live)', 'b2 (karaoke)', 'White Christmas'], ['Rock'], 1985);
  add('Band', 'Untagged', songs('u', 2), []);
  add('Rocker', 'Loud', songs('r', 8), ['Classic Rock', 'Hard Rock', 'Pop'], 1988);
  add('Friend', 'Hello', songs('f', 6), ['Rock'], 1989);
  add('Jazzer', 'Smooth', songs('j', 12), ['Jazz'], 1959);
  add('Loner', 'Alone', songs('l', 3), ['Comedy']);
  add('Carols', 'Yule', ['Jingle Bells', 'Silent Night', 'Let It Snow', 'Deck the Halls', 'Sleigh Ride', 'Feliz Navidad', 'Winter Wonderland', 'Rudolph', 'Christmas Time', 'Xmas Eve', 'Holiday'], ['Holiday']);
  add('Guest', 'Hits', songs('v', 3), ['Pop'], 2001, 'Various Artists');
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const db = s.services.db;
  const user = db.get<{ id: string }>("SELECT id FROM users WHERE name = 'admin'")!.id;
  const track = (title: string) => db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const artist = (name: string) => db.get<{ id: string }>('SELECT id FROM artists WHERE name = ?', name)!.id;
  const get = async (path: string) => {
    const res = await s.call('GET', path, { token });
    assert.equal(res.status, 200, `${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  let at = s.clock.now - 10 * DAY;
  const play = (title: string, times = 1, when?: number) => {
    for (let i = 0; i < times; i++) db.run('INSERT INTO plays (user_id, track_id, played_at) VALUES (?, ?, ?)', user, track(title), when ?? at++);
  };
  return { ...s, token, db, user, track, artist, get, play };
}

test('every album gets one broad genre: by its songs, else by its artist, else Other', async () => {
  const s = await setup();
  const genres = await s.get('/genres');
  assert.deepEqual(genres.map((g: any) => [g.name, g.albums, g.tracks]), [['Pop', 1, 3], ['Rock', 5, 31], ['Jazz', 1, 12], ['Other', 2, 14]]);
  const of = (title: string) => s.db.get<{ genre: string }>('SELECT genre FROM albums WHERE title = ?', title)!.genre;
  assert.equal(of('Untagged'), 'Rock', "no tags of its own: its artist's other albums are rock");
  assert.equal(of('Loud'), 'Rock', 'two of its three tags are rock');
  const rock = await s.get('/genres/Rock/albums?limit=2');
  assert.deepEqual([rock.total, rock.items.map((a: any) => a.title)], [5, ['Hello', 'Loud']]);
  assert.deepEqual((await s.get('/genres/Nonsense/albums')).items, []);
});

test('a new account has no stations and no top mixes, but the library\'s genres and decades are there', async () => {
  const s = await setup();
  assert.deepEqual(await s.get('/home/stations'), []);
  assert.deepEqual(await s.get('/home/mixes'), []);
  const made = await s.get('/made');
  // A mix needs variety: no artist more than four times, ten songs at least. One jazz artist is not a mix.
  assert.deepEqual(made.map((m: any) => m.id), ['genre:Rock', 'decade:1980']);
  assert.equal((await s.call('GET', '/mixes/genre:Pop', { token: s.token })).status, 404, 'three songs are not a mix');
  for (const id of ['nonsense', 'genre:Nonsense', 'genre:Other', 'decade:1985', 'daily:nobody', 'season:christmas', 'season:easter']) {
    assert.equal((await s.call('GET', `/mixes/${id}`, { token: s.token })).status, 404, id);
  }
});

test('a Daily Mix for each artist played most: theirs and what goes with them, the same all day', async () => {
  const s = await setup();
  s.play('b1', 5);
  s.play('b2', 3);
  s.play('j1', 2);
  s.play('v1', 9); // by Guest, on a Various Artists album: Guest is the artist
  const stations = await s.get('/home/stations');
  assert.deepEqual(stations.map((m: any) => m.title), ['Guest Mix', 'Band Mix', 'Jazzer Mix']);
  const band = stations[1];
  assert.deepEqual([band.id, band.kind, band.day], [`daily:${s.artist('Band')}`, 'daily', '2027-01-15']);
  assert.ok(band.count >= 20, String(band.count));

  const mix = await s.get(`/mixes/${band.id}`);
  const artists = mix.tracks.map((t: any) => t.artists[0].name);
  assert.equal(mix.tracks.length, band.count);
  assert.equal(artists[0], 'Band');
  assert.ok(artists.includes('Rocker') && artists.includes('Friend'), 'other rock artists are in it');
  assert.ok(!mix.tracks.some((t: any) => /karaoke/.test(t.title)));
  for (let i = 1; i < artists.length; i++) assert.notEqual(artists[i], artists[i - 1], `no artist twice running (${i})`);

  // The same when asked again; the same late at night; new the next day.
  const ids = mix.tracks.map((t: any) => t.id);
  assert.deepEqual((await s.get(`/mixes/${band.id}`)).tracks.map((t: any) => t.id), ids);
  s.clock.now += 3 * 3_600_000;
  assert.deepEqual((await s.get(`/mixes/${band.id}`)).tracks.map((t: any) => t.id), ids);
  // For someone fourteen hours ahead it is already tomorrow.
  const ahead = await s.get(`/mixes/${band.id}?tzOffset=-840`);
  assert.equal(ahead.day, '2027-01-16');
  // ... and having flown back west, they keep that mix: it is not made a third time.
  const back = await s.get(`/mixes/${band.id}`);
  assert.deepEqual(back.tracks.map((t: any) => t.id), ahead.tracks.map((t: any) => t.id));

  // A hidden song leaves the mix at once.
  await s.call('PUT', `/hidden/tracks/${back.tracks[3].id}`, { token: s.token });
  const after = await s.get(`/mixes/${band.id}`);
  assert.deepEqual(after.tracks.map((t: any) => t.id), back.tracks.map((t: any) => t.id).filter((id: string) => id !== back.tracks[3].id));
});

test('genre and decade mixes: some you know, more you do not, nobody too often, no odd versions', async () => {
  const s = await setup();
  for (const title of ['b1', 'b2', 'b3', 'r1', 'r2', 'f1']) s.play(title, 2);
  s.play('j1');
  const top = await s.get('/home/mixes');
  assert.deepEqual(top.map((m: any) => m.id), ['genre:Rock']);
  assert.equal(top[0].artists.length, 3);

  const rock = await s.get('/mixes/genre:Rock');
  const titles: string[] = rock.tracks.map((t: any) => t.title);
  assert.equal(rock.title, 'Rock Mix');
  // 28 rock songs that are not live, karaoke or Christmas; at most four by each of three artists.
  assert.equal(titles.length, 12);
  assert.ok(!titles.some((t) => /Live|karaoke|Christmas/.test(t)), titles.join());
  const perArtist = new Map<string, number>();
  for (const t of rock.tracks) perArtist.set(t.artists[0].name, (perArtist.get(t.artists[0].name) ?? 0) + 1);
  assert.deepEqual([...perArtist.values()], [4, 4, 4]);
  // The second and fourth of every five are ones the listener knows.
  const known = new Set(['b1', 'b2', 'b3', 'r1', 'r2', 'f1']);
  assert.ok(known.has(titles[1]!) && known.has(titles[3]!), titles.join());
  assert.ok(!known.has(titles[0]!) && !known.has(titles[2]!), titles.join());

  const eighties = await s.get('/mixes/decade:1980');
  assert.equal(eighties.title, '80s Mix');
  assert.ok(eighties.tracks.every((t: any) => ['Band', 'Rocker', 'Friend'].includes(t.artists[0].name)));
  assert.ok(!eighties.tracks.some((t: any) => t.title === 'White Christmas'));
});

test('"This Is" for the artists played most, favourites first, one version of each song', async () => {
  const s = await setup();
  s.play('b7', 4);
  s.play('b3', 2);
  s.play('j2', 1);
  await s.call('PUT', `/likes/tracks/${s.track('b9')}`, { token: s.token });
  const made = await s.get('/made');
  assert.deepEqual(made.slice(0, 2).map((m: any) => m.title), ['This Is Band', 'This Is Jazzer']);
  const mix = await s.get(`/mixes/artist:${s.artist('Band')}`);
  const titles = mix.tracks.map((t: any) => t.title);
  assert.deepEqual(titles.slice(0, 3), ['b7', 'b9', 'b3']);
  assert.equal(titles.length, 15, 'twelve, two untagged and White Christmas; not the live and karaoke takes');
  assert.equal(mix.art, null);
});

test('seasonal mixes appear in their season only', async () => {
  const s = await setup();
  assert.ok(!(await s.get('/made')).some((m: any) => m.kind === 'season'));
  s.clock.now -= 25 * DAY; // 21 December
  const made = await s.get('/made');
  assert.equal(made[0].id, 'season:christmas');
  const mix = await s.get('/mixes/season:christmas');
  const titles: string[] = mix.tracks.map((t: any) => t.title);
  assert.ok(titles.includes('White Christmas') && titles.includes('Jingle Bells'));
  assert.ok(!titles.includes('Holiday'), 'a song called Holiday on a Christmas album is... on a Christmas album');
});
