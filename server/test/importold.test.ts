import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { importOld } from '../src/importold.ts';
import { testServer } from './helpers.ts';

/** An old Slopify database, with the tables as the old server made them. */
async function oldDatabase(file: string, now: number) {
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user',
      must_change_pw INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_seen INTEGER, local_password INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE artists (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_name TEXT NOT NULL, image_hash TEXT);
    CREATE TABLE albums (id TEXT PRIMARY KEY, name TEXT NOT NULL, artist_id TEXT, artist TEXT NOT NULL, year INTEGER, dir TEXT NOT NULL, added_at INTEGER NOT NULL, sort_name TEXT NOT NULL);
    CREATE TABLE tracks (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, mtime INTEGER NOT NULL, size INTEGER NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL,
      artists TEXT NOT NULL, artist_ids TEXT NOT NULL, album_id TEXT NOT NULL, album TEXT NOT NULL, album_artist TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL);
    CREATE TABLE gone_tracks (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, album_id TEXT NOT NULL, duration_ms INTEGER NOT NULL, removed_at INTEGER NOT NULL);
    CREATE TABLE likes (user_id TEXT NOT NULL, track_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, track_id));
    CREATE TABLE album_likes (user_id TEXT NOT NULL, album_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, album_id));
    CREATE TABLE artist_follows (user_id TEXT NOT NULL, artist_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, artist_id));
    CREATE TABLE playlists (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, cover_hash TEXT);
    CREATE TABLE playlist_tracks (playlist_id TEXT NOT NULL, pos INTEGER NOT NULL, track_id TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY (playlist_id, pos));
    CREATE TABLE plays (user_id TEXT NOT NULL, track_id TEXT NOT NULL, at INTEGER NOT NULL, client TEXT, src TEXT, PRIMARY KEY (user_id, at, track_id));
    CREATE TABLE prefs (user_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE unmatched_plays (user_id TEXT NOT NULL, at INTEGER NOT NULL, dedupe_key TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0, client TEXT, recording_mbid TEXT, release_mbid TEXT, artist_names_json TEXT NOT NULL DEFAULT '[]', artist_mbids_json TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE library_folders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE library_order (user_id TEXT NOT NULL, item_id TEXT NOT NULL, folder_id TEXT, pos INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
    CREATE TABLE shares (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
      resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, description TEXT, expires_at INTEGER NOT NULL, allow_download INTEGER NOT NULL DEFAULT 0,
      allow_original INTEGER NOT NULL DEFAULT 0, password_hash TEXT, max_plays INTEGER, play_count INTEGER NOT NULL DEFAULT 0, view_count INTEGER NOT NULL DEFAULT 0,
      last_accessed_at INTEGER, revoked_at INTEGER);
    CREATE TABLE lastfm_sessions (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, session_key TEXT NOT NULL, api_key TEXT NOT NULL);
    CREATE TABLE koito_tokens (user_id TEXT PRIMARY KEY, token TEXT NOT NULL);
  `);
  const run = (sql: string, ...p: (string | number | null)[]) => old.prepare(sql).run(...p);
  run('INSERT INTO users (id, name, pass_hash, role, created) VALUES (?, ?, ?, ?, ?)', 'u-ann', 'ann', await hashPassword('ann-old-password'), 'user', 1000);
  run('INSERT INTO users (id, name, pass_hash, role, created) VALUES (?, ?, ?, ?, ?)', 'u-adm', 'Admin', await hashPassword('the-old-admin-pw'), 'admin', 900);
  for (const [id, name] of [['ar-band', 'Band'], ['ar-gone', 'Gone Band']]) run('INSERT INTO artists (id, name, sort_name) VALUES (?, ?, ?)', id!, name!, name!);
  for (const [id, name, artist] of [['al-lp', 'LP', 'Band'], ['al-gone', 'Lost', 'Gone Band']]) run("INSERT INTO albums (id, name, artist, dir, added_at, sort_name) VALUES (?, ?, ?, '', 1, ?)", id!, name!, artist!, name!);
  const song = (id: string, file: string, title: string, artist: string, albumId: string, album: string) =>
    run("INSERT INTO tracks (id, path, mtime, size, title, artist, artists, artist_ids, album_id, album, album_artist, duration_ms, added_at) VALUES (?, ?, 1, 1, ?, ?, '[]', '[]', ?, ?, ?, 200000, 1)", id, file, title, artist, albumId, album, artist);
  song('t1', '/mnt/old-music/Band/LP/01 One.mp3', 'One', 'Band', 'al-lp', 'LP'); // found by where the file is
  song('t2', '/mnt/old-music/Band/LP (2019)/2. Two.mp3', 'Two', 'Band', 'al-lp', 'LP'); // moved since: found by its names
  song('t3', '/mnt/old-music/Gone Band/Lost/01 Far.mp3', 'Far', 'Gone Band', 'al-gone', 'Lost'); // not here
  run("INSERT INTO gone_tracks (id, title, artist, album_id, duration_ms, removed_at) VALUES ('t-old', 'Deleted Long Ago', 'Band', 'al-lp', 1000, 5)");

  run("INSERT INTO likes VALUES ('u-ann', 't1', 2000), ('u-ann', 't3', 2001), ('u-adm', 't2', 2002)");
  run("INSERT INTO album_likes VALUES ('u-ann', 'al-lp', 2100), ('u-ann', 'al-gone', 2101)");
  run("INSERT INTO artist_follows VALUES ('u-ann', 'ar-band', 2200), ('u-ann', 'ar-gone', 2201)");
  run("INSERT INTO playlists VALUES ('pl-1', 'u-ann', 'Favourites', 3000, 3500, 'somehash')");
  run("INSERT INTO playlist_tracks VALUES ('pl-1', 0, 't2', 3001), ('pl-1', 1, 't3', 3002), ('pl-1', 2, 't1', 3003), ('pl-1', 3, 't2', 3004)");
  run("INSERT INTO plays VALUES ('u-ann', 't1', 5000, 'web', 'album:al-lp'), ('u-ann', 't2', 6000, 'ios', 'playlist:pl-1'), ('u-ann', 't1', 7000, NULL, NULL), ('u-ann', 't3', 8000, 'web', 'artist:ar-gone'), ('u-ann', 't-old', 8500, 'web', NULL), ('u-ann', 't-unknown', 8600, 'web', NULL)");
  run("INSERT INTO unmatched_plays VALUES ('u-ann', 9000, 'k', 'Elsewhere', 'Stranger', 'Far Away', 0, 'listenbrainz-import', NULL, NULL, '[\"Stranger\"]', '[]')");
  run('INSERT INTO prefs VALUES (?, ?, ?)', 'u-ann', JSON.stringify({ autoplay: false, dislikes: { t2: 1, t3: 1 }, libraryOrder: ['pl-1'], shareDefaults: { expiryDays: 30 } }), 4000);
  run("INSERT INTO library_folders VALUES ('f-1', 'u-ann', 'Folder', 1, 2)");
  run("INSERT INTO library_order VALUES ('u-ann', 'f-1', NULL, 0), ('u-ann', 'pl-1', 'f-1', 0), ('u-ann', 'al-lp', NULL, 1), ('u-ann', 'ar-band', NULL, 2), ('u-ann', 'al-gone', NULL, 3)");
  const share = (id: string, token: string, type: string, item: string, expires: number, revoked: number | null, hash: string | null) =>
    run('INSERT INTO shares (id, owner_user_id, created_at, updated_at, token, resource_type, resource_id, description, expires_at, password_hash, play_count, revoked_at) VALUES (?, ?, 1, 1, ?, ?, ?, ?, ?, ?, 3, ?)',
      id, 'u-ann', token, type, item, 'hello', expires, hash, revoked);
  share('s-1', 'A'.repeat(43), 'playlist', 'pl-1', now + 86_400_000, null, await hashPassword('share-pw'));
  share('s-2', 'B'.repeat(43), 'album', 'al-lp', now + 86_400_000, 5, null); // revoked
  share('s-3', 'C'.repeat(43), 'track', 't1', now - 1, null, null); // ended
  share('s-4', 'D'.repeat(43), 'track', 't3', now + 86_400_000, null, null); // the song is not here
  run("INSERT INTO lastfm_sessions VALUES ('u-ann', 'ann_fm', 'session-key', 'the-key'), ('u-adm', 'adm_fm', 'other-session', 'another-key')");
  run("INSERT INTO koito_tokens VALUES ('u-ann', 'koito-token')");
  old.close();
}

test('what people had in the old Slopify comes over; a second run adds nothing', async () => {
  const s = await testServer({ lastfmApiKey: 'the-key', lastfmApiSecret: 'x' });
  s.music.add('Band/LP/01 One.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'One', trackNo: 1 });
  s.music.add('Band/LP/02 Two.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'Two', trackNo: 2 });
  s.music.add('Band/LP/03 Three.mp3', { artists: ['Band'], albumArtist: 'Band', album: 'LP', title: 'Three', trackNo: 3 });
  const file = path.join(path.dirname(s.music.dir), 'old.db');
  await oldDatabase(file, s.clock.now);
  const { db, config } = s.services;
  assert.throws(() => importOld(db, config, file, s.clock.now), /no songs yet/);
  await s.services.scanner.scan();

  const report = importOld(db, config, file, s.clock.now);
  assert.deepEqual({ ...report, notes: report.notes.length }, {
    songs: { old: 3, matched: 2 }, accounts: { added: 1, existing: 1 }, likes: 2, savedAlbums: 1, followedArtists: 1, hidden: 1,
    playlists: { added: 1, songs: 3, songsNotFound: 1 }, plays: { added: 3, keptAside: 3 }, folders: 1, shares: 1, lastfm: 1, notes: 5,
  });
  assert.match(report.notes.join('\n'), /Playlist "Favourites": 1 song\(s\) are not in the library now: Gone Band - Far/);
  assert.match(report.notes.join('\n'), /1 of the old library's 3 songs were not found/);

  // Ann signs in with the password she had; the admin here keeps the one set here.
  const ann = await s.login('ann', 'ann-old-password');
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'the-old-admin-pw' } })).status, 401);
  const get = async (p: string, token = ann) => (await s.call('GET', p, { token })).body;

  assert.deepEqual((await get('/likes/tracks')).items.map((t: any) => t.title ?? t.track?.title), ['One']);
  assert.deepEqual((await get('/likes/albums')).map((a: any) => a.title ?? a.album?.title), ['LP']);
  assert.equal((await get('/likes/artists')).length, 1);
  assert.deepEqual(Object.values(await get('/hidden/tracks/ids')), [4000]);
  const prefs = await get('/prefs');
  assert.deepEqual([prefs.autoplay, prefs.shareDefaults, prefs.dislikes, prefs.libraryOrder], [false, { expiryDays: 30 }, undefined, undefined]);

  const playlist = await get('/playlists/pl-1');
  assert.deepEqual([playlist.name, playlist.createdAt, playlist.items.map((i: any) => i.track.title)], ['Favourites', 3000, ['Two', 'One', 'Two']]);

  const history = await get('/history');
  assert.deepEqual(history.map((h: any) => [h.track.title, h.at, h.client]), [['One', 7000, null], ['Two', 6000, 'ios'], ['One', 5000, 'web']]);
  assert.deepEqual(
    db.all('SELECT source_kind, played_at FROM plays WHERE source_kind IS NOT NULL ORDER BY played_at').map((r: any) => [r.source_kind, r.played_at]),
    [['album', 5000], ['playlist', 6000]],
  );
  // Plays of songs that are not here wait for them.
  const waiting = await get('/history/unmatched');
  assert.deepEqual(waiting.items.map((i: any) => `${i.artist} - ${i.title}`).sort(), ['Band - Deleted Long Ago', 'Gone Band - Far', 'Stranger - Elsewhere']);
  s.music.add('Gone Band/Lost/01 Far.mp3', { artists: ['Gone Band'], album: 'Lost', title: 'Far' });
  await s.services.scanner.scan();
  assert.equal(s.services.history.reconcile(), 1);

  // The link someone was sent still opens, with its password.
  const share = await s.app.inject({ method: 'POST', url: `/api/v1/public/shares/${'A'.repeat(43)}/unlock`, payload: { password: 'share-pw' } });
  assert.equal(share.statusCode, 200);
  for (const token of ['B', 'C', 'D']) assert.equal((await s.app.inject({ method: 'GET', url: `/api/v1/public/shares/${token.repeat(43)}` })).statusCode, 404);
  assert.deepEqual(db.all<{ user_id: string; username: string }>('SELECT user_id, username FROM scrobble_links').map((r) => [r.user_id, r.username]), [['u-ann', 'ann_fm']]);
  assert.deepEqual(
    db.all("SELECT kind, item_id IS NOT NULL AS has, folder_id, position FROM library_places WHERE user_id = 'u-ann' ORDER BY folder_id IS NOT NULL, position").map((r: any) => [r.kind, r.folder_id, r.position]),
    [['folder', null, 0], ['album', null, 1], ['artist', null, 2], ['playlist', 'f-1', 0]],
  );

  // Again: nothing twice. What Ann changed since stays as she left it.
  await s.call('DELETE', `/playlists/pl-1/items/${playlist.items[0].id}`, { token: ann });
  const again = importOld(db, config, file, s.clock.now);
  // "Far" has arrived in the library since: the like on it and the link to it come over now. Nothing else is new.
  assert.deepEqual([again.accounts, again.likes, again.playlists.added, again.plays.added, again.shares, again.lastfm], [{ added: 0, existing: 2 }, 1, 0, 0, 1, 0]);
  assert.equal((await get('/playlists/pl-1')).items.length, 2);

  assert.throws(() => importOld(db, config, path.join(path.dirname(file), 'nope.db'), 1));
  const other = path.join(path.dirname(file), 'other.db');
  new DatabaseSync(other).exec('CREATE TABLE x (y)');
  assert.throws(() => importOld(db, config, other, 1), /not an old Slopify database/);
});
