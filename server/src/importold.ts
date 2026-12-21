// Brings what people made in the old Slopify (before the rebuild) into this
// one: accounts with their passwords, likes, saved albums, followed
// artists, playlists, listening history, hidden songs, Your Library's
// order, share links and the Last.fm link.
//
// The library itself is not brought over: this server scans the music
// folder anew, and the old songs are matched to the new ones by where the
// file is, else by title, artist and album. Run it after the first scan.
// It can be run again: nothing is added twice.
import { DatabaseSync } from 'node:sqlite';
import type { Config } from './core/config.ts';
import type { Db } from './core/db.ts';
import { newId } from './core/ids.ts';
import { nameKey } from './core/match.ts';
import { matchKey } from './user/history.ts';

export interface ImportReport {
  songs: { old: number; matched: number };
  accounts: { added: number; existing: number };
  likes: number;
  savedAlbums: number;
  followedArtists: number;
  hidden: number;
  playlists: { added: number; songs: number; songsNotFound: number };
  plays: { added: number; keptAside: number };
  folders: number;
  shares: number;
  lastfm: number;
  /** What could not be brought over, for the person to read. */
  notes: string[];
}

export function importOld(db: Db, config: Config, oldFile: string, now: number): ImportReport {
  const old = new DatabaseSync(oldFile, { readOnly: true });
  try {
    return run(db, config, old, now);
  } finally {
    old.close();
  }
}

function run(db: Db, config: Config, old: DatabaseSync, now: number): ImportReport {
  const all = <T>(sql: string, ...params: (string | number)[]) => old.prepare(sql).all(...params) as T[];
  const tables = new Set(all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
  const columns = (table: string) => new Set(all<{ name: string }>(`PRAGMA table_info(${table})`).map((r) => r.name));
  for (const needed of ['users', 'tracks', 'albums', 'artists']) {
    if (!tables.has(needed)) throw new Error(`That is not an old Slopify database: it has no "${needed}" table`);
  }
  if (!db.get('SELECT 1 FROM tracks LIMIT 1')) throw new Error('This server has no songs yet. Let the first scan finish, then import.');

  const report: ImportReport = {
    songs: { old: 0, matched: 0 }, accounts: { added: 0, existing: 0 }, likes: 0, savedAlbums: 0, followedArtists: 0, hidden: 0,
    playlists: { added: 0, songs: 0, songsNotFound: 0 }, plays: { added: 0, keptAside: 0 }, folders: 0, shares: 0, lastfm: 0, notes: [],
  };

  // --- which old song is which new one -------------------------------------------
  interface OldTrack { id: string; path: string; title: string; artist: string; album: string; album_id: string; duration_ms: number }
  const oldTracks = all<OldTrack>('SELECT id, path, title, artist, album, album_id, duration_ms FROM tracks');
  const mine = db.all<{ id: string; path: string; title: string; album: string; album_id: string; artist: string | null }>(
    `SELECT t.id, t.path, t.title, al.title AS album, t.album_id,
            (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist
     FROM tracks t JOIN albums al ON al.id = t.album_id`);
  const byPath = new Map(mine.map((t) => [t.path.normalize('NFC'), t]));
  /** By name, only where the name is of one song: two songs called the same cannot be told apart. */
  const unique = (key: (t: (typeof mine)[number]) => string) => {
    const map = new Map<string, (typeof mine)[number] | null>();
    for (const t of mine) map.set(key(t), map.has(key(t)) ? null : t);
    return map;
  };
  const byAll = unique((t) => `${matchKey(t.title, t.artist ?? '')}|${nameKey(t.album)}`);
  const byTitle = unique((t) => matchKey(t.title, t.artist ?? ''));
  const track = new Map<string, string>();
  const albumVotes = new Map<string, Map<string, number>>();
  const oldById = new Map<string, OldTrack>();
  for (const t of oldTracks) {
    oldById.set(t.id, t);
    // The old server may have had the music folder at another place: the end of the path is what counts.
    const parts = t.path.replaceAll('\\', '/').normalize('NFC').split('/').filter(Boolean);
    let found: (typeof mine)[number] | null | undefined;
    for (let i = 0; i < parts.length - 1 && !found; i++) found = byPath.get(parts.slice(i).join('/'));
    found ??= byAll.get(`${matchKey(t.title, t.artist)}|${nameKey(t.album)}`) ?? byTitle.get(matchKey(t.title, t.artist));
    if (!found) continue;
    track.set(t.id, found.id);
    let votes = albumVotes.get(t.album_id);
    if (!votes) albumVotes.set(t.album_id, (votes = new Map()));
    votes.set(found.album_id, (votes.get(found.album_id) ?? 0) + 1);
  }
  report.songs = { old: oldTracks.length, matched: track.size };
  // An old album is the new album most of its songs are on now.
  const album = new Map([...albumVotes].map(([id, votes]) => [id, [...votes].sort((a, b) => b[1] - a[1])[0]![0]]));
  const artistByName = new Map(db.all<{ id: string; name_key: string }>('SELECT id, name_key FROM artists').map((a) => [a.name_key, a.id]));
  const artist = new Map<string, string>();
  for (const a of all<{ id: string; name: string }>('SELECT id, name FROM artists')) {
    const id = artistByName.get(nameKey(a.name));
    if (id) artist.set(a.id, id);
  }
  /** Songs that were removed from the old library but still have plays. */
  const gone = new Map(
    tables.has('gone_tracks') ? all<{ id: string; title: string; artist: string }>('SELECT id, title, artist FROM gone_tracks').map((g) => [g.id, g]) : [],
  );

  db.transaction(() => {
    // --- accounts ------------------------------------------------------------------
    // An account of the same name here is the same person: what they had is added to it, its password stays.
    const user = new Map<string, string>();
    for (const u of all<{ id: string; name: string; pass_hash: string; role: string; must_change_pw: number; created: number; last_seen: number | null }>(
      'SELECT id, name, pass_hash, role, must_change_pw, created, last_seen FROM users')) {
      const existing = db.get<{ id: string }>('SELECT id FROM users WHERE name = ? OR id = ?', u.name, u.id);
      if (existing) {
        user.set(u.id, existing.id);
        report.accounts.existing++;
        continue;
      }
      db.run(
        'INSERT INTO users (id, name, password_hash, role, must_change_password, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        u.id, u.name, u.pass_hash, u.role === 'admin' ? 'admin' : 'user', u.must_change_pw ? 1 : 0, u.created, u.last_seen,
      );
      user.set(u.id, u.id);
      report.accounts.added++;
    }

    // --- likes, saved albums, followed artists, hidden songs --------------------------
    for (const l of all<{ user_id: string; track_id: string; at: number }>('SELECT user_id, track_id, at FROM likes')) {
      const [u, t] = [user.get(l.user_id), track.get(l.track_id)];
      if (u && t) report.likes += db.run('INSERT OR IGNORE INTO track_likes (user_id, track_id, liked_at) VALUES (?, ?, ?)', u, t, l.at);
    }
    if (tables.has('album_likes')) {
      for (const l of all<{ user_id: string; album_id: string; at: number }>('SELECT user_id, album_id, at FROM album_likes')) {
        const [u, a] = [user.get(l.user_id), album.get(l.album_id)];
        if (u && a) report.savedAlbums += db.run('INSERT OR IGNORE INTO album_saves (user_id, album_id, saved_at) VALUES (?, ?, ?)', u, a, l.at);
      }
    }
    if (tables.has('artist_follows')) {
      for (const f of all<{ user_id: string; artist_id: string; at: number }>('SELECT user_id, artist_id, at FROM artist_follows')) {
        const [u, a] = [user.get(f.user_id), artist.get(f.artist_id)];
        if (u && a) report.followedArtists += db.run('INSERT OR IGNORE INTO artist_follows (user_id, artist_id, followed_at) VALUES (?, ?, ?)', u, a, f.at);
      }
    }
    // Settings. Hidden songs used to be kept among them.
    if (tables.has('prefs')) {
      for (const p of all<{ user_id: string; json: string; updated: number }>('SELECT user_id, json, updated FROM prefs')) {
        const u = user.get(p.user_id);
        if (!u) continue;
        let prefs: Record<string, unknown>;
        try {
          prefs = JSON.parse(p.json) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (!prefs || typeof prefs !== 'object') continue;
        for (const id of Object.keys((prefs.dislikes as object | undefined) ?? {})) {
          const t = track.get(id);
          if (t) report.hidden += db.run('INSERT OR IGNORE INTO track_dislikes (user_id, track_id, disliked_at) VALUES (?, ?, ?)', u, t, p.updated);
        }
        // The old server kept the account's address among the settings.
        if (typeof prefs.email === 'string' && /^[^@\s]+@[^@\s]+$/.test(prefs.email.trim())) {
          const email = prefs.email.trim().toLowerCase();
          if (!db.get('SELECT 1 FROM users WHERE lower(email) = ?', email)) db.run('UPDATE users SET email = ? WHERE id = ? AND email IS NULL', email, u);
        }
        const { dislikes: _, libraryOrder: __, email: ___, ...rest } = prefs;
        db.run('INSERT OR IGNORE INTO prefs (user_id, json, updated_at) VALUES (?, ?, ?)', u, JSON.stringify(rest), p.updated);
      }
    }

    // --- playlists -----------------------------------------------------------------
    const playlist = new Map<string, string>();
    const playlistColumns = columns('playlists');
    for (const p of all<{ id: string; user_id: string; name: string; created: number; updated: number }>('SELECT id, user_id, name, created, updated FROM playlists')) {
      const u = user.get(p.user_id);
      if (!u) continue;
      playlist.set(p.id, p.id);
      // Brought over before: left as it is now.
      if (db.get('SELECT 1 FROM playlists WHERE id = ?', p.id)) continue;
      db.run('INSERT INTO playlists (id, user_id, name, art, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)', p.id, u, p.name, p.created, p.updated);
      report.playlists.added++;
      let position = 0;
      const lost: string[] = [];
      for (const item of all<{ track_id: string; added: number }>('SELECT track_id, added FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos', p.id)) {
        const t = track.get(item.track_id);
        if (!t) {
          const was = oldById.get(item.track_id) ?? gone.get(item.track_id);
          lost.push(was ? `${was.artist} - ${was.title}` : item.track_id);
          continue;
        }
        db.run('INSERT INTO playlist_items (id, playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?, ?)', newId(), p.id, t, position++, item.added);
      }
      report.playlists.songs += position;
      report.playlists.songsNotFound += lost.length;
      if (lost.length) report.notes.push(`Playlist "${p.name}": ${lost.length} song(s) are not in the library now: ${lost.slice(0, 20).join('; ')}${lost.length > 20 ? '; ...' : ''}`);
    }
    if (playlistColumns.has('cover_hash') && all('SELECT 1 FROM playlists WHERE cover_hash IS NOT NULL LIMIT 1').length) {
      report.notes.push('Pictures people uploaded for their playlists are not brought over: upload them again.');
    }

    // --- listening history -----------------------------------------------------------
    const playColumns = columns('plays');
    const aside = (u: string, at: number, title: string, artistName: string, albumTitle: string | null, durationMs: number, client: string | null,
                   extra: { recording?: string | null; release?: string | null; artists?: string; mbids?: string } = {}) =>
      db.run(
        `INSERT OR IGNORE INTO unmatched_plays (user_id, played_at, match_key, title, artist, album, duration_ms, client, recording_mbid, release_mbid, artists, artist_mbids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        u, at, matchKey(title, artistName), title, artistName, albumTitle, durationMs, client, extra.recording ?? null, extra.release ?? null,
        extra.artists ?? JSON.stringify([artistName]), extra.mbids ?? '[]',
      );
    const plays = old.prepare(`SELECT user_id, track_id, at, client, ${playColumns.has('src') ? 'src' : 'NULL AS src'} FROM plays`);
    for (const p of plays.iterate() as Iterable<{ user_id: string; track_id: string; at: number; client: string | null; src: string | null }>) {
      const u = user.get(p.user_id);
      if (!u) continue;
      const t = track.get(p.track_id);
      if (!t) {
        // The song is not here (yet): its plays wait, and count again when it arrives.
        const was: Partial<OldTrack> & { title: string; artist: string } | undefined = oldById.get(p.track_id) ?? gone.get(p.track_id);
        if (was) report.plays.keptAside += aside(u, p.at, was.title, was.artist, was.album ?? null, was.duration_ms ?? 0, p.client);
        continue;
      }
      // What it was picked from: 'album:<id>', 'playlist:<id>' or 'artist:<id>'.
      const [kind, ...rest] = (p.src ?? '').split(':');
      const from = rest.join(':');
      const source = kind === 'album' ? album.get(from) : kind === 'playlist' ? playlist.get(from) : kind === 'artist' ? artist.get(from) : undefined;
      report.plays.added += db.run(
        'INSERT OR IGNORE INTO plays (user_id, track_id, played_at, client, source_kind, source_id) VALUES (?, ?, ?, ?, ?, ?)',
        u, t, p.at, p.client, source ? kind! : null, source ?? null,
      );
    }
    if (tables.has('unmatched_plays')) {
      for (const p of all<{ user_id: string; at: number; title: string; artist: string; album: string | null; duration_ms: number; client: string | null;
                            recording_mbid: string | null; release_mbid: string | null; artist_names_json: string; artist_mbids_json: string }>(
        'SELECT user_id, at, title, artist, album, duration_ms, client, recording_mbid, release_mbid, artist_names_json, artist_mbids_json FROM unmatched_plays')) {
        const u = user.get(p.user_id);
        if (u) report.plays.keptAside += aside(u, p.at, p.title, p.artist, p.album, p.duration_ms, p.client,
          { recording: p.recording_mbid, release: p.release_mbid, artists: p.artist_names_json, mbids: p.artist_mbids_json });
      }
    }

    // --- Your Library: folders and the order of things -------------------------------
    if (tables.has('library_folders') && tables.has('library_order')) {
      const folder = new Set<string>();
      for (const f of all<{ id: string; user_id: string; name: string; created: number; updated: number }>('SELECT id, user_id, name, created, updated FROM library_folders')) {
        const u = user.get(f.user_id);
        if (!u) continue;
        folder.add(f.id);
        report.folders += db.run('INSERT OR IGNORE INTO library_folders (id, user_id, name, art, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)', f.id, u, f.name, f.created, f.updated);
      }
      for (const o of all<{ user_id: string; item_id: string; folder_id: string | null; pos: number }>('SELECT user_id, item_id, folder_id, pos FROM library_order ORDER BY pos')) {
        const u = user.get(o.user_id);
        if (!u) continue;
        const place: [string, string | undefined] = folder.has(o.item_id) ? ['folder', o.item_id]
          : playlist.has(o.item_id) ? ['playlist', o.item_id]
          : album.has(o.item_id) ? ['album', album.get(o.item_id)]
          : ['artist', artist.get(o.item_id)];
        if (!place[1]) continue;
        db.run('INSERT OR IGNORE INTO library_places (user_id, kind, item_id, folder_id, position) VALUES (?, ?, ?, ?, ?)',
          u, place[0], place[1], o.folder_id && folder.has(o.folder_id) ? o.folder_id : null, o.pos);
      }
    }

    // --- share links: the addresses people were sent keep working ----------------------
    if (tables.has('shares')) {
      for (const s of all<{ id: string; owner_user_id: string; created_at: number; token: string; resource_type: 'track' | 'album' | 'playlist'; resource_id: string;
                            description: string | null; expires_at: number; allow_download: number; allow_original: number; password_hash: string | null;
                            max_plays: number | null; play_count: number; view_count: number; last_accessed_at: number | null; revoked_at: number | null }>('SELECT * FROM shares')) {
        const u = user.get(s.owner_user_id);
        const item = s.resource_type === 'track' ? track.get(s.resource_id) : s.resource_type === 'album' ? album.get(s.resource_id) : playlist.get(s.resource_id);
        if (!u || !item || s.revoked_at || s.expires_at <= now) continue;
        report.shares += db.run(
          `INSERT OR IGNORE INTO shares (id, user_id, token, kind, item_id, description, created_at, expires_at, allow_download, allow_original,
                                         password_hash, max_plays, play_count, view_count, last_accessed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          s.id, u, s.token, s.resource_type, item, s.description ?? '', s.created_at, s.expires_at, s.allow_download ? 1 : 0, s.allow_original ? 1 : 0,
          s.password_hash, s.max_plays, s.play_count, s.view_count, s.last_accessed_at,
        );
      }
    }

    // --- Last.fm: a link is tied to the API key it was made with -----------------------
    if (tables.has('lastfm_sessions')) {
      let otherKey = 0;
      for (const l of all<{ user_id: string; username: string; session_key: string; api_key: string }>('SELECT user_id, username, session_key, api_key FROM lastfm_sessions')) {
        const u = user.get(l.user_id);
        if (!u) continue;
        if (!config.lastfmApiKey || l.api_key !== config.lastfmApiKey) {
          otherKey++;
          continue;
        }
        report.lastfm += db.run("INSERT OR IGNORE INTO scrobble_links (user_id, service, username, secret, linked_at) VALUES (?, 'lastfm', ?, ?, ?)", u, l.username, l.session_key, now);
      }
      if (otherKey) report.notes.push(`${otherKey} Last.fm link(s) were made with another API key than this server has (LASTFM_API_KEY): those people connect Last.fm again.`);
    }
    if (tables.has('koito_tokens') && all('SELECT 1 FROM koito_tokens LIMIT 1').length) {
      report.notes.push('Koito and ListenBrainz tokens are not brought over: connect again under scrobbling.');
    }
  });

  if (report.songs.matched < report.songs.old) {
    report.notes.unshift(`${report.songs.old - report.songs.matched} of the old library's ${report.songs.old} songs were not found in this one. Their plays are kept and count again when the songs arrive.`);
  }
  return report;
}
