// Pictures the library lacks: a cover for an album that has none, a
// portrait of an artist, a wide backdrop for the artist's page.
//
// Looked for in the music folder first (artist.jpg and backdrop.jpg in the
// artist's folder; an album's cover is the scanner's business). Then the
// plugins that are switched on are asked, in order. What they find is kept,
// and saved beside the music (cover.jpg, artist.jpg, backdrop.jpg) when the
// library is writable, so every other player has it too.
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../core/db.ts';
import { nameKey } from '../core/match.ts';
import type { Plugins } from '../plugins/plugins.ts';
import { imageKind, type Artwork } from './artwork.ts';

type Kind = 'album' | 'artist' | 'backdrop';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const LOCAL: Record<'artist' | 'backdrop', string[]> = { artist: ['artist'], backdrop: ['backdrop', 'fanart'] };
const CAPABILITY = { album: 'albumCover', artist: 'artistPicture', backdrop: 'artistBackdrop' } as const;
const FS_TIMEOUT_MS = 3000;

/** A disk that has stopped answering must not hold the task. */
const soon = <T>(work: Promise<T>): Promise<T | null> =>
  Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), FS_TIMEOUT_MS).unref())]);

export class Pictures {
  private readonly db: Db;
  private readonly artwork: Artwork;
  private readonly plugins: Plugins;
  private readonly musicDir: string;
  private readonly saveToLibrary: boolean;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(deps: { db: Db; artwork: Artwork; plugins: Plugins; musicDir: string; saveToLibrary: boolean; now: () => number; log: (message: string) => void }) {
    this.db = deps.db;
    this.artwork = deps.artwork;
    this.plugins = deps.plugins;
    this.musicDir = deps.musicDir;
    this.saveToLibrary = deps.saveToLibrary;
    this.now = deps.now;
    this.log = deps.log;
  }

  counts() {
    return this.db.get<{ albums: number; covers: number; artists: number; portraits: number; backdrops: number }>(`
      SELECT (SELECT COUNT(*) FROM albums WHERE track_count > 0) AS albums,
             (SELECT COUNT(*) FROM albums WHERE track_count > 0 AND art IS NOT NULL) AS covers,
             (SELECT COUNT(*) FROM artists WHERE album_count > 0) AS artists,
             (SELECT COUNT(*) FROM artists WHERE album_count > 0 AND art IS NOT NULL) AS portraits,
             (SELECT COUNT(*) FROM artists WHERE album_count > 0 AND backdrop IS NOT NULL) AS backdrops`)!;
  }

  /** What lacks a picture and is due to be looked for, oldest wait first. Only artists with albums of their own. */
  pending(kind: Kind, limit: number): string[] {
    const [table, column, listed] = kind === 'album'
      ? ['albums', 'art', 'x.track_count > 0']
      : ['artists', kind === 'artist' ? 'art' : 'backdrop', "x.album_count > 0 AND x.name_key != 'various artists'"];
    return this.db.all<{ id: string }>(
      `SELECT x.id FROM ${table} x LEFT JOIN picture_lookups l ON l.kind = ? AND l.id = x.id
       WHERE x.${column} IS NULL AND ${listed} AND COALESCE(l.next_try_at, 0) <= ?
       ORDER BY COALESCE(l.next_try_at, 0), x.num LIMIT ?`,
      kind, this.now(), limit,
    ).map((r) => r.id);
  }

  /** The one folder all of an album's songs are in, relative to the music folder; null when they are spread out. */
  private albumFolder(albumId: string): string | null {
    const dirs = new Set(
      this.db.all<{ path: string }>('SELECT path FROM tracks WHERE album_id = ? AND missing_since IS NULL', albumId).map((t) => path.posix.dirname(t.path)),
    );
    return dirs.size === 1 ? [...dirs][0]! : null;
  }

  /**
   * The artist's own folder: the one named after them that holds albums of
   * theirs ("Aaron Smith/Some Album/..."). A folder named after several
   * people ("Aaron Smith & Indiblu") is nobody's. Null when they have none.
   */
  private artistFolder(artistId: string): string | null {
    const artist = this.db.get<{ name: string }>('SELECT name FROM artists WHERE id = ?', artistId);
    if (!artist) return null;
    // As a folder is named: characters a file system does not take are left out or swapped for look-alikes.
    const folded = (s: string) => nameKey(s).replace(/[\\/:*?"<>|\uFF1A\uFF0F\uFF1F.]/g, '').replace(/\s+/g, ' ').trim();
    const wanted = folded(artist.name);
    for (const al of this.db.all<{ id: string }>('SELECT id FROM albums WHERE artist_id = ? AND track_count > 0', artistId)) {
      const dir = this.albumFolder(al.id);
      if (dir === null) continue;
      const parent = path.posix.dirname(dir);
      if (parent !== '.' && parent !== '' && wanted !== '' && folded(path.posix.basename(parent)) === wanted) return parent;
    }
    return null;
  }

  private async local(folder: string | null, names: string[]): Promise<Uint8Array | null> {
    if (folder === null) return null;
    const dir = path.join(this.musicDir, folder);
    const entries = await soon(fsp.readdir(dir, { withFileTypes: true }));
    if (!entries) return null;
    const files = new Map(entries.filter((e) => !e.isDirectory()).map((e) => [e.name.toLowerCase(), e.name]));
    for (const name of names) {
      for (const ext of EXTENSIONS) {
        const hit = files.get(name + ext);
        if (hit) return soon(fsp.readFile(path.join(dir, hit)));
      }
    }
    return null;
  }

  /** Writes the picture into the folder under `name`, unless one of that name is there already or the library is not to be written to. */
  private async saveBeside(folder: string | null, name: string, bytes: Uint8Array, ext: string) {
    if (!this.saveToLibrary || folder === null) return;
    const dir = path.join(this.musicDir, folder);
    try {
      const have = new Set((await fsp.readdir(dir)).map((n) => n.toLowerCase()));
      if (EXTENSIONS.some((e) => have.has(name + e))) return;
      const file = path.join(dir, `${name}.${ext}`);
      await fsp.writeFile(`${file}.part`, bytes);
      await fsp.rename(`${file}.part`, file);
    } catch (err) {
      this.log(`pictures: could not save ${name}.${ext} in ${folder}: ${(err as Error).message}`);
    }
  }

  /**
   * Looks for one picture. Returns 'found', 'none' (looked everywhere,
   * remembered), or 'unasked' (nobody to ask, or nobody could be reached:
   * tried again soon, and not counted).
   */
  async find(kind: Kind, id: string): Promise<'found' | 'none' | 'unasked'> {
    const album = kind === 'album'
      ? this.db.get<{ title: string; year: number | null; mbid: string | null; artist: string }>(
          'SELECT al.title, al.year, al.mbid, a.name AS artist FROM albums al JOIN artists a ON a.id = al.artist_id WHERE al.id = ?', id)
      : undefined;
    const artist = kind !== 'album' ? this.db.get<{ name: string; mbid: string | null }>('SELECT name, mbid FROM artists WHERE id = ?', id) : undefined;
    if (!album && !artist) return 'none';
    const folder = kind === 'album' ? this.albumFolder(id) : this.artistFolder(id);

    let bytes = kind === 'album' ? null : await this.local(folder, LOCAL[kind]);
    let fromPlugin = false;
    let answered = false;
    // Whichever kind it is, a provider is asked the same way: here is what is wanted, give the picture or null.
    const providers = bytes ? [] : album
      ? this.plugins.providers('albumCover').map((p) => ({ plugin: p.plugin, ask: () => p.ask({ title: album.title, artist: album.artist, year: album.year, mbid: album.mbid }) }))
      : this.plugins.providers(CAPABILITY[kind as 'artist' | 'backdrop']).map((p) => ({ plugin: p.plugin, ask: () => p.ask({ name: artist!.name, mbid: artist!.mbid }) }));
    for (const provider of providers) {
      try {
        const got = await provider.ask();
        answered = true;
        if (got && imageKind(got)) {
          bytes = got;
          fromPlugin = true;
          break;
        }
      } catch (err) {
        this.log(`pictures: ${provider.plugin}: ${(err as Error).message}`);
      }
    }

    const art = bytes ? this.artwork.store(bytes, this.now()) : null;
    if (art && bytes) {
      if (kind === 'album') this.db.run('UPDATE albums SET fetched_art = ?, art = COALESCE(art, ?) WHERE id = ?', art, art, id);
      else this.db.run(`UPDATE artists SET ${kind === 'artist' ? 'art' : 'backdrop'} = ? WHERE id = ?`, art, id);
      this.db.run('DELETE FROM picture_lookups WHERE kind = ? AND id = ?', kind, id);
      if (fromPlugin) await this.saveBeside(folder, kind === 'album' ? 'cover' : kind, bytes, imageKind(bytes)!.ext);
      return 'found';
    }
    // With nobody to ask, nothing is remembered: a plugin switched on later is asked straight away.
    if (!providers.length) return 'unasked';
    const tries = (this.db.get<{ tries: number }>('SELECT tries FROM picture_lookups WHERE kind = ? AND id = ?', kind, id)?.tries ?? 0) + (answered ? 1 : 0);
    const wait = !answered ? HOUR : tries <= 4 ? 7 * DAY : 30 * DAY;
    this.db.run(
      'INSERT INTO picture_lookups (kind, id, tries, next_try_at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET tries = excluded.tries, next_try_at = excluded.next_try_at',
      kind, id, tries, this.now() + wait,
    );
    return answered ? 'none' : 'unasked';
  }
}
