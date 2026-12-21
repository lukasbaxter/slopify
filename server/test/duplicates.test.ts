import assert from 'node:assert/strict';
import test from 'node:test';
import { testServer } from './helpers.ts';

const FLAC = { codec: 'FLAC', bitrate: 900_000, bitDepth: 16 };

test('an album that is in the library twice shows each song once, from its fullest edition, with everyone credited', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const me = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });
  const song = (folder: string, disc: number, no: number, title: string, artists: string[], more: object = {}) =>
    s.music.add(`Metro/${folder}/${disc}-${String(no).padStart(2, '0')} ${title}.flac`,
      { artists, albumArtist: 'Metro', album: 'Spider', title, trackNo: no, discNo: disc, ...FLAC, ...more });
  // The standard edition, fully credited; the deluxe one, with only the main artist on its songs, and a second disc.
  song('Spider', 1, 1, 'Annihilate', ['Metro', 'Swae Lee', 'Offset']);
  song('Spider', 1, 2, 'Calling', ['Metro', 'NAV']);
  song('Spider (Deluxe)', 1, 1, 'Annihilate', ['Metro'], { durationMs: 181_000 });
  song('Spider (Deluxe)', 1, 2, 'Calling', ['Metro']);
  song('Spider (Deluxe)', 2, 1, 'Another Dimension', ['Pop Money']);
  // One song is there as an old MP3 beside the FLAC, and one title really is on the album twice.
  s.music.add('Metro/Spider (Deluxe)/2-01 Another Dimension.mp3', { artists: ['Pop Money'], albumArtist: 'Metro', album: 'Spider', title: 'Another Dimension', trackNo: 1, discNo: 2 });
  song('Spider (Deluxe)', 2, 2, 'Interlude', ['Metro']);
  song('Spider (Deluxe)', 2, 3, 'Interlude', ['Metro']);
  await s.services.scanner.scan();

  const artist = (await me('GET', '/artists?limit=50')).body.items.find((a: any) => a.name === 'Metro');
  const page = (await me('GET', `/artists/${artist.id}`)).body;
  assert.equal(page.albums.length, 1);
  const album = (await me('GET', `/albums/${page.albums[0].id}`)).body;
  const shown = album.tracks.map((t: any) => `${t.discNo}.${t.trackNo} ${t.title} [${t.artists.map((a: any) => a.name).join(', ')}]`);
  assert.deepEqual(shown, [
    '1.1 Annihilate [Metro, Swae Lee, Offset]',
    '1.2 Calling [Metro, NAV]',
    '2.1 Another Dimension [Pop Money]',
    '2.2 Interlude [Metro]',
    '2.3 Interlude [Metro]',
  ]);
  assert.equal(album.trackCount, 5);
  // The copies are kept: they are the deluxe folder's files that are listed.
  const db = s.services.db;
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE missing_since IS NULL')!.n, 8);
  assert.ok(db.all<{ path: string }>('SELECT path FROM tracks WHERE duplicate_of IS NULL').every((t) => t.path.includes('(Deluxe)') && t.path.endsWith('.flac')));
  // Search and the artist's count see one of each.
  assert.equal((await me('GET', '/search?q=annihilate')).body.tracks.length, 1);
  assert.equal(artist.trackCount, 5);

  // A second scan changes nothing; when the kept copy goes, the other takes its place.
  assert.equal((await s.services.scanner.scan()).note, null);
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE duplicate_of IS NOT NULL')!.n, 3);
  s.music.remove('Metro/Spider (Deluxe)/1-02 Calling.flac');
  await s.services.scanner.scan();
  const after = (await me('GET', `/albums/${album.id}`)).body.tracks.map((t: any) => t.title);
  assert.deepEqual(after, ['Annihilate', 'Calling', 'Another Dimension', 'Interlude', 'Interlude']);
});

test('guests named in a title are credited', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  const add = (no: number, title: string) => s.music.add(`Bruno/Magic/0${no} ${title}.mp3`, { artists: ['Bruno'], albumArtist: 'Bruno', album: 'Magic', title, trackNo: no });
  add(1, 'Finesse (Remix) Feat. Cardi B');
  add(2, 'Song (feat. A, Tyler, The Creator & B)');
  add(3, 'Other [ft. C]');
  add(4, 'Dance (With Strings)');
  await s.services.scanner.scan();
  const albumId = s.services.db.get<{ id: string }>('SELECT id FROM albums')!.id;
  const tracks = (await s.call('GET', `/albums/${albumId}`, { token })).body.tracks;
  assert.deepEqual(tracks.map((t: any) => t.artists.map((a: any) => a.name).join(' + ')), [
    'Bruno + Cardi B', 'Bruno + A + Tyler, The Creator + B', 'Bruno + C', 'Bruno',
  ]);
});

test('who is on a song is asked of a music database when the file names its recording', async () => {
  const s = await testServer();
  const token = await s.login('admin', 'first-password');
  s.music.add('Cardi B/Please Me/01 Please Me.mp3', { artists: ['Cardi B'], albumArtist: 'Cardi B', album: 'Please Me', title: 'Please Me', mbid: 'rec-1' });
  s.music.add('Cardi B/Please Me/02 Other.mp3', { artists: ['cardi b', 'Someone Local'], albumArtist: 'Cardi B', album: 'Please Me', title: 'Other', trackNo: 2, mbid: 'rec-2' });
  s.music.add('Cardi B/Please Me/03 Untagged.mp3', { artists: ['Cardi B'], albumArtist: 'Cardi B', album: 'Please Me', title: 'Untagged', trackNo: 3 });
  s.music.add('Bruno Mars/Solo/01 Alone.mp3', { artists: ['Bruno Mars'], albumArtist: 'Bruno Mars', album: 'Solo', title: 'Alone' });
  await s.services.scanner.scan();
  const asked: string[] = [];
  await s.services.plugins.add({
    id: 'db', name: 'DB', description: '', version: '1',
    setup: () => ({
      trackCredits: async (r) => {
        asked.push(r.mbid);
        return r.mbid === 'rec-1' ? ['Cardi B', 'Bruno Mars'] : r.mbid === 'rec-2' ? ['Cardi B', 'New Guest'] : null;
      },
    }),
  }, true);
  const credits = s.services.trackCredits;
  assert.equal((await s.call('PUT', '/plugins/db', { token, body: { enabled: true } })).status, 200);
  let added = 0;
  for (const t of credits.pending(100)) added += (await credits.settle(t)) ?? 0;
  credits.finish();
  assert.deepEqual([asked.sort(), added], [['rec-1', 'rec-2'], 2]);
  const albumId = s.services.db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'Please Me'")!.id;
  const tracks = (await s.call('GET', `/albums/${albumId}`, { token })).body.tracks;
  // The database's people first; who only the file names stays; the album stays Cardi B's.
  assert.deepEqual(tracks.map((t: any) => t.artists.map((a: any) => a.name).join(' + ')), ['Cardi B + Bruno Mars', 'Cardi B + New Guest + Someone Local', 'Cardi B']);
  // Bruno Mars is the one artist the library already had, and the song is on his page.
  const artists = (await s.call('GET', '/artists?limit=50', { token })).body.items;
  assert.equal(artists.filter((a: any) => a.name === 'Bruno Mars').length, 1);
  assert.equal(artists.find((a: any) => a.name === 'Bruno Mars').trackCount, 2);
  // Asked once.
  assert.equal(credits.pending(100).length, 0);
});
