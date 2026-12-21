import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import metadata from '../../plugins/metadata/plugin.ts';
import { PNG, testServer } from './helpers.ts';

/** A picture big enough to count as one, different for each name. */
const picture = (name: string) => Buffer.concat([Buffer.from(PNG()), Buffer.alloc(3000, name)]);

type Reply = { status?: number; json?: unknown; picture?: string };
/** The pretend internet: answers by host and path, and writes down what was asked. */
function internet(routes: Record<string, Reply | ((url: URL) => Reply)>) {
  const asked: string[] = [];
  const fetch = async (address: string) => {
    const url = new URL(address);
    asked.push(url.host + url.pathname);
    const route = routes[url.host + url.pathname];
    const r = typeof route === 'function' ? route(url) : route;
    if (!r) return new Response('', { status: 404 });
    return r.picture ? new Response(picture(r.picture), { status: r.status ?? 200 }) : new Response(JSON.stringify(r.json ?? null), { status: r.status ?? 200 });
  };
  return { fetch, asked, routes };
}

async function setup(routes: Record<string, Reply | ((url: URL) => Reply)>, config = {}) {
  const net = internet(routes);
  const s = await testServer(config, { pluginFetch: net.fetch as never });
  s.music.add('Björk/Homogenic/01 Hunter.mp3', { artists: ['Björk'], albumArtist: 'Björk', album: 'Homogenic', title: 'Hunter', year: 1997 });
  s.music.add('Björk/Post/01 Army of Me.mp3', { artists: ['Björk'], albumArtist: 'Björk', album: 'Post', title: 'Army of Me', year: 1995 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const me = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });
  const run = async () => {
    await me('POST', '/tasks/pictures/run');
    await s.services.scheduler.idle();
    return (await me('GET', '/tasks')).body.find((t: any) => t.id === 'pictures').lastRun.summary as string;
  };
  const artist = async () => {
    const id = s.services.db.get<{ id: string }>("SELECT id FROM artists WHERE name = 'Björk'")!.id;
    return (await me('GET', `/artists/${id}`)).body;
  };
  const cover = (title: string) => s.services.db.get<{ art: string | null }>('SELECT art FROM albums WHERE title = ?', title)!.art;
  const file = (...parts: string[]) => path.join(s.music.dir, ...parts);
  return { ...s, ...net, token, me, run, artist, cover, file };
}

const DEEZER_ALBUMS = (url: URL): Reply => ({
  json: { data: [
    { title: 'Homogenic (Live)', artist: { name: 'Björk' }, cover_xl: 'https://img.example/live.jpg' },
    { title: 'Homogenic', artist: { name: 'Someone Else' }, cover_xl: 'https://img.example/wrong.jpg' },
    ...(url.searchParams.get('q')!.includes('Homogenic') ? [{ title: 'HOMOGENIC', artist: { name: 'Bjork' }, cover_xl: 'https://img.example/homogenic.jpg' }] : []),
  ] },
});

test('with no plugin, only pictures in the music folder are used, and nothing is remembered as missing', async () => {
  const s = await setup({});
  fs.writeFileSync(s.file('Björk', 'artist.jpg'), picture('local'));
  assert.equal(await s.run(), 'Found 0 covers, 1 artist pictures, 0 backdrops (looked for 4)');
  assert.ok((await s.artist()).art);
  assert.equal((await s.artist()).backdrop, null);
  assert.equal(s.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM picture_lookups')!.n, 0);
  assert.deepEqual(s.asked, []);
});

test('the metadata plugin finds covers, artist pictures and backdrops, and they are saved beside the music', async () => {
  const s = await setup({
    'api.deezer.com/search/album': DEEZER_ALBUMS,
    'img.example/homogenic.jpg': { picture: 'homogenic' },
    'api.deezer.com/search/artist': { json: { data: [
      { name: 'Bjork', nb_fan: 10, picture_xl: 'https://img.example/small-fanbase.jpg' },
      { name: 'Björk', nb_fan: 900, picture_xl: 'https://img.example/bjork.jpg' },
      { name: 'Björk Tribute', nb_fan: 5000, picture_xl: 'https://img.example/tribute.jpg' },
    ] } },
    'img.example/bjork.jpg': { picture: 'bjork' },
    'www.theaudiodb.com/api/v1/json/123/search.php': { json: { artists: [{ strArtist: 'Björk', strArtistThumb: 'https://img.example/thumb.jpg', strArtistFanart: null, strArtistFanart2: 'https://img.example/fanart2.jpg' }] } },
    'img.example/fanart2.jpg': { picture: 'fanart' },
  });
  await s.services.plugins.add(metadata, true);
  assert.deepEqual((await s.me('GET', '/plugins')).body[0].provides, ['trackCredits', 'albumCover', 'artistPicture', 'artistBackdrop']);
  await s.me('PUT', '/plugins/metadata', { values: { sources: ['deezer', 'theaudiodb'] } });

  assert.equal(await s.run(), 'Found 1 covers, 1 artist pictures, 1 backdrops (looked for 4)');
  // The right album of the right artist, whatever the capitals and accents; the artist with the most listeners of that exact name.
  assert.ok(s.cover('Homogenic'));
  assert.equal(s.cover('Post'), null);
  const artist = await s.artist();
  assert.ok(artist.art && artist.backdrop && artist.art !== artist.backdrop);
  assert.deepEqual(artist.albums.map((a: any) => [a.title, a.art !== null]), [['Homogenic', true], ['Post', false]]);
  // Beside the music, for any other player.
  assert.deepEqual(fs.readFileSync(s.file('Björk', 'Homogenic', 'cover.png')), picture('homogenic'));
  assert.deepEqual(fs.readFileSync(s.file('Björk', 'artist.png')), picture('bjork'));
  assert.deepEqual(fs.readFileSync(s.file('Björk', 'backdrop.png')), picture('fanart'));

  // A scan keeps what was found; the album that has none is not asked for again for a week.
  await s.services.scanner.scan();
  assert.ok(s.cover('Homogenic'));
  s.asked.length = 0;
  assert.equal(await s.run(), 'Nothing to look for');
  s.clock.now += 6 * 86_400_000;
  assert.equal(await s.run(), 'Nothing to look for');
  s.clock.now += 2 * 86_400_000;
  assert.equal(await s.run(), 'Found 0 covers, 0 artist pictures, 0 backdrops (looked for 1)');
  assert.deepEqual(s.asked, ['api.deezer.com/search/album']);
});

test('sources are asked in rank; an outage is not taken for "there is none"; the library can be left untouched', async () => {
  const s = await setup({
    'mooi.home.example:8080/v1/pictures/album': (url) => (url.searchParams.get('title') === 'Post' ? { picture: 'mooi-post' } : { status: 404 }),
    'musicbrainz.org/ws/2/release-group/': { json: { 'release-groups': [
      { id: 'aaaa', title: 'Homogenic', 'artist-credit': [{ name: 'Other' }] },
      { id: 'bbbb', title: 'Homogenic', 'artist-credit': [{ name: 'Björk' }] },
    ] } },
    'coverartarchive.org/release-group/bbbb/front-1200': { picture: 'caa-homogenic' },
    'api.deezer.com/search/album': { json: { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } } },
    'api.deezer.com/search/artist': { json: { data: [{ name: 'Björk', nb_fan: 1, picture_xl: 'https://cdn.example/images/artist//500x500.jpg' }] } },
  }, { saveToLibrary: false });
  await s.services.plugins.add(metadata, true);
  await s.me('PUT', '/plugins/metadata', { values: { mooi: 'http://mooi.home.example:8080/', theaudiodbKey: '' } });
  assert.deepEqual((await s.me('GET', '/plugins')).body[0].provides, ['trackCredits', 'albumCover', 'artistPicture', 'artistBackdrop']);
  await s.me('PUT', '/tasks/pictures/settings', { values: { artists: false, backdrops: false } });

  // Mooi first, as ranked: it has Post. For Homogenic it has none, so MusicBrainz is asked, and Deezer never.
  assert.equal(await s.run(), 'Found 2 covers, 0 artist pictures, 0 backdrops (looked for 2)');
  // (Which album is looked up first is not fixed.)
  assert.deepEqual([...s.asked].sort(), [
    'coverartarchive.org/release-group/bbbb/front-1200', 'mooi.home.example:8080/v1/pictures/album', 'mooi.home.example:8080/v1/pictures/album',
    'musicbrainz.org/ws/2/release-group/',
  ]);
  assert.ok(s.cover('Homogenic') && s.cover('Post') && s.cover('Homogenic') !== s.cover('Post'));
  // SAVE_TO_LIBRARY=0: nothing is written into the music folder.
  assert.deepEqual(fs.readdirSync(s.file('Björk', 'Post')), ['01 Army of Me.mp3']);

  // Deezer's grey silhouette is no picture of anyone. Mooi has none; nobody else can be asked for a portrait.
  await s.me('PUT', '/tasks/pictures/settings', { values: { covers: false, artists: true } });
  assert.equal(await s.run(), 'Found 0 covers, 0 artist pictures, 0 backdrops (looked for 1)');
  assert.equal((await s.artist()).art, null);

  // A source that is down: tried again within the hour, not in a week.
  s.routes['mooi.home.example:8080/v1/pictures/artist'] = { status: 502 };
  s.routes['api.deezer.com/search/artist'] = { status: 503 };
  s.clock.now += 8 * 86_400_000;
  await s.run();
  const due = s.services.db.get<{ next_try_at: number }>("SELECT next_try_at FROM picture_lookups WHERE kind = 'artist'")!.next_try_at;
  assert.equal(due, s.clock.now + 3_600_000);
  assert.ok(s.logs.some((l) => /pictures: metadata: Mooi answered 502/.test(l)));
});
