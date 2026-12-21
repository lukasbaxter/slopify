// Moving a listening history in and out. A listen names a song by title
// and artist; it becomes a play when the library has that song. Listens
// that fit no song are kept aside (unmatched_plays), so an export gives
// back everything that was imported, and they become plays later: when the
// song arrives, or when the listener says which song it is.
import fs from 'node:fs';
import type { Db } from '../core/db.ts';
import { badRequest, notFound } from '../core/errors.ts';
import type { ZipFile } from '../share/zip.ts';
import { koitoListens, lines, sniff, zipEntries } from './historyformats.ts';

/** A name as listens are matched by: no brackets, no punctuation, no case. */
export const matchName = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const matchKey = (title: string, artist: string) => JSON.stringify([matchName(title), matchName(artist)]);
/** "A feat. B", "A & B", "A, B": the first of them. */
const leadArtist = (artist: string) => artist.split(/\s+(?:feat\.?|ft\.?|featuring|with|x|&|and)\s+|\s*[,;/]\s*/i)[0] ?? artist;

interface Listen {
  at: number; title: string; artist: string; album: string | null; durationMs: number; client: string;
  recordingMbid: string | null; releaseMbid: string | null; artists: string[]; artistMbids: string[];
}
type Format = 'lines' | 'zip' | 'koito';

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const primary = (item: any): unknown => item?.aliases?.find((a: any) => a?.is_primary)?.alias ?? item?.aliases?.[0]?.alias;

/** One record of any of the formats as a listen, or null when it is not one. */
export function readListen(value: any, format: Format, now: number): Listen | null {
  const meta = value?.track_metadata ?? value?.metadata ?? {};
  const info = meta.additional_info ?? {};
  const lead = Array.isArray(value?.artists) ? (value.artists.find((a: any) => a?.is_primary) ?? value.artists[0]) : null;
  const title = text(meta.track_name ?? value?.track?.title ?? primary(value?.track) ?? value?.track_name, 512);
  const artist = text(meta.artist_name ?? lead?.name ?? primary(lead) ?? value?.artist_name ?? value?.artist, 512);
  const when = value?.listened_at ?? value?.timestamp ?? value?.at;
  // Seconds, milliseconds, or a date in words.
  const at = typeof when === 'number' ? (when < 100_000_000_000 ? when * 1000 : when) : Date.parse(String(when ?? ''));
  if (!title || !artist || !Number.isSafeInteger(at) || at < 0 || at > now + 86_400_000) return null;
  const seconds = Number(value?.track?.duration ?? info.duration ?? 0);
  const durationMs = Math.round(seconds > 0 && seconds < 86_400 ? seconds * 1000 : Number(info.duration_ms ?? 0));
  const names = (Array.isArray(value?.artists) ? value.artists : []).map((a: any) => text(a?.name ?? primary(a), 256)).filter(Boolean).slice(0, 20);
  const mbids = (Array.isArray(value?.artists) ? value.artists.map((a: any) => a?.mbid) : Array.isArray(info.artist_mbids) ? info.artist_mbids : [])
    .map((m: unknown) => text(m, 64)).filter(Boolean).slice(0, 20);
  return {
    at, title, artist,
    album: text(meta.release_name ?? primary(value?.album) ?? value?.album_name, 512),
    durationMs: Number.isSafeInteger(durationMs) && durationMs > 0 && durationMs <= 86_400_000 ? durationMs : 0,
    client: text(value?.client ?? info.submission_client, 80) ?? (format === 'koito' ? 'koito-import' : 'listenbrainz-import'),
    recordingMbid: text(value?.track?.mbid ?? info.recording_mbid, 64),
    releaseMbid: text(value?.album?.mbid ?? info.release_mbid, 64),
    artists: names.length ? names : [artist.slice(0, 256)],
    artistMbids: mbids,
  };
}

interface Row {
  at: number; client: string | null; title: string; artist: string; album: string | null; durationMs: number;
  recordingMbid: string | null; releaseMbid: string | null; artists: string[]; artistMbids: string[]; albumArtist: string;
}

export class History {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** Every song in the library by what a listen would call it. */
  private librarySongs(): Map<string, string> {
    const songs = new Map<string, string>();
    const rows = this.db.all<{ id: string; title: string; artists: string }>(
      `SELECT t.id, t.title, (SELECT json_group_array(name) FROM (SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
                               WHERE ta.track_id = t.id ORDER BY ta.position)) AS artists
       FROM tracks t ORDER BY t.missing_since IS NULL, t.num`);
    for (const row of rows) {
      const names = JSON.parse(row.artists) as string[];
      // Under the first artist, and under all of them as a credit is usually written.
      for (const credit of new Set([names[0] ?? '', names.join(', '), names.join(' & ')])) songs.set(matchKey(row.title, credit), row.id);
    }
    return songs;
  }

  private find(songs: Map<string, string>, title: string, artist: string): string | undefined {
    return songs.get(matchKey(title, artist)) ?? songs.get(matchKey(title, leadArtist(artist)));
  }

  async import(userId: string, file: string) {
    const format = await sniff(file);
    const songs = this.librarySongs();
    const result = { records: 0, imported: 0, unmatched: 0, duplicates: 0, invalid: 0 };
    let batch: Listen[] = [];
    const flush = () => {
      const listens = batch;
      batch = [];
      this.db.transaction(() => {
        for (const l of listens) {
          const key = matchKey(l.title, l.artist);
          const trackId = this.find(songs, l.title, l.artist);
          if (trackId) {
            // The same listen imported before the song was in the library: it is a play now, not a new one.
            const wasAside = this.db.run('DELETE FROM unmatched_plays WHERE user_id = ? AND played_at = ? AND match_key = ?', userId, l.at, key);
            const added = this.db.run('INSERT OR IGNORE INTO plays (user_id, track_id, played_at, client) VALUES (?, ?, ?, ?)', userId, trackId, l.at, l.client);
            if (added && !wasAside) result.imported++;
            else result.duplicates++;
          } else {
            const added = this.db.run(
              `INSERT OR IGNORE INTO unmatched_plays (user_id, played_at, match_key, title, artist, album, duration_ms, client, recording_mbid, release_mbid, artists, artist_mbids)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              userId, l.at, key, l.title, l.artist, l.album, l.durationMs, l.client, l.recordingMbid, l.releaseMbid, JSON.stringify(l.artists), JSON.stringify(l.artistMbids),
            );
            if (added) {
              result.imported++;
              result.unmatched++;
            } else result.duplicates++;
          }
        }
      });
    };
    const take = (value: unknown) => {
      result.records++;
      const listen = readListen(value, format, this.now());
      if (!listen) return void result.invalid++;
      batch.push(listen);
      if (batch.length >= 1000) flush();
    };
    const takeLines = async (chunks: AsyncIterable<Buffer>) => {
      for await (const line of lines(chunks)) {
        if (!line.trim()) continue;
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          result.records++;
          result.invalid++;
          continue;
        }
        take(value);
      }
    };
    try {
      if (format === 'zip') {
        let files = 0;
        for await (const entry of zipEntries(file, (name) => /^listens\/\d{4}\/\d{1,2}\.jsonl$/i.test(name))) {
          files++;
          await takeLines(entry.data);
        }
        if (!files) throw new Error('The zip file has no ListenBrainz listens in it (listens/YYYY/MM.jsonl)');
      } else if (format === 'koito') {
        for await (const value of koitoListens(fs.createReadStream(file))) take(value);
      } else {
        await takeLines(fs.createReadStream(file));
      }
    } catch (err) {
      // What was read before the file went wrong is kept; importing again adds nothing twice.
      flush();
      throw badRequest(`The file could not be read to its end: ${(err as Error).message}`);
    }
    flush();
    if (!result.records) throw badRequest('There are no listens in that file');
    return result;
  }

  /**
   * Listens kept aside whose song is in the library now become plays.
   * Run after a scan (for everyone) and before an export.
   */
  reconcile(userId?: string): number {
    const waiting = this.db.all<{ user_id: string; played_at: number; match_key: string; title: string; artist: string; client: string | null }>(
      'SELECT user_id, played_at, match_key, title, artist, client FROM unmatched_plays WHERE (? IS NULL OR user_id = ?)', userId ?? null, userId ?? null);
    if (!waiting.length) return 0;
    const songs = this.librarySongs();
    let moved = 0;
    this.db.transaction(() => {
      for (const w of waiting) {
        const trackId = this.find(songs, w.title, w.artist);
        if (trackId) moved += this.promote(w.user_id, w.played_at, w.match_key, trackId, w.client);
      }
    });
    return moved;
  }

  private promote(userId: string, at: number, key: string, trackId: string, client: string | null): number {
    this.db.run('INSERT OR IGNORE INTO plays (user_id, track_id, played_at, client) VALUES (?, ?, ?, ?)', userId, trackId, at, client);
    return this.db.run('DELETE FROM unmatched_plays WHERE user_id = ? AND played_at = ? AND match_key = ?', userId, at, key);
  }

  unmatched(userId: string, offset: number, limit: number) {
    const totals = this.db.get<{ songs: number; listens: number }>(
      'SELECT COUNT(DISTINCT match_key) AS songs, COUNT(*) AS listens FROM unmatched_plays WHERE user_id = ?', userId)!;
    return {
      items: this.db.all<{ key: string; title: string; artist: string; album: string | null; listens: number; lastAt: number }>(
        `SELECT match_key AS key, title, artist, album, COUNT(*) AS listens, MAX(played_at) AS lastAt
         FROM unmatched_plays WHERE user_id = ? GROUP BY match_key ORDER BY listens DESC, lastAt DESC, match_key LIMIT ? OFFSET ?`,
        userId, limit, offset,
      ),
      total: totals.songs,
      listens: totals.listens,
    };
  }

  /** "This unmatched song is that song": all its listens become plays. */
  match(userId: string, key: string, trackId: string): number {
    if (!this.db.get('SELECT 1 FROM tracks WHERE id = ?', trackId)) throw notFound('track');
    const rows = this.db.all<{ played_at: number; client: string | null }>(
      'SELECT played_at, client FROM unmatched_plays WHERE user_id = ? AND match_key = ?', userId, key);
    if (!rows.length) throw notFound('unmatched song');
    return this.db.transaction(() => rows.reduce((n, r) => n + this.promote(userId, r.played_at, key, trackId, r.client), 0));
  }

  /** "This unmatched album (or artist) is that one": listens whose title fits exactly one song there become plays. */
  matchCollection(userId: string, input: { kind: 'album' | 'artist'; targetId: string; sourceName: string; sourceArtist?: string | undefined }) {
    const tracks = this.db.all<{ id: string; title: string }>(
      input.kind === 'album'
        ? 'SELECT id, title FROM tracks WHERE album_id = ? AND missing_since IS NULL AND duplicate_of IS NULL'
        : 'SELECT t.id, t.title FROM tracks t JOIN track_artists ta ON ta.track_id = t.id WHERE ta.artist_id = ? AND t.missing_since IS NULL AND t.duplicate_of IS NULL',
      input.targetId,
    );
    if (!tracks.length) throw notFound(input.kind);
    const byTitle = new Map<string, string | null>();
    // A title that two songs there share cannot be told apart: left for matching by hand.
    for (const t of tracks) byTitle.set(matchName(t.title), byTitle.has(matchName(t.title)) && byTitle.get(matchName(t.title)) !== t.id ? null : t.id);
    const name = matchName(input.sourceName);
    const artist = input.sourceArtist ? matchName(input.sourceArtist) : null;
    const rows = this.db
      .all<{ played_at: number; match_key: string; title: string; artist: string; album: string | null; client: string | null }>(
        'SELECT played_at, match_key, title, artist, album, client FROM unmatched_plays WHERE user_id = ?', userId)
      .filter((r) =>
        input.kind === 'album'
          ? matchName(r.album ?? '') === name && (!artist || matchName(r.artist) === artist || matchName(leadArtist(r.artist)) === artist)
          : matchName(r.artist) === name || matchName(leadArtist(r.artist)) === name);
    if (!rows.length) throw notFound(`unmatched ${input.kind}`);
    let matched = 0;
    this.db.transaction(() => {
      for (const r of rows) {
        const trackId = byTitle.get(matchName(r.title));
        if (trackId) matched += this.promote(userId, r.played_at, r.match_key, trackId, r.client);
      }
    });
    return { matched, remaining: rows.length - matched };
  }

  reset(userId: string) {
    return this.db.transaction(() => {
      this.db.run('DELETE FROM play_events WHERE user_id = ?', userId);
      this.db.run('DELETE FROM scrobble_queue WHERE user_id = ?', userId);
      return {
        plays: this.db.run('DELETE FROM plays WHERE user_id = ?', userId),
        unmatched: this.db.run('DELETE FROM unmatched_plays WHERE user_id = ?', userId),
      };
    });
  }

  // --- export ------------------------------------------------------------------

  /** Every listen of an account, oldest first: plays and those kept aside. Read a thousand at a time. */
  private *rows(userId: string): Generator<Row> {
    this.reconcile(userId);
    const artistsOf = `(SELECT json_group_array(json_object('name', name, 'mbid', mbid)) FROM
      (SELECT a.name, a.mbid FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position))`;
    for (let after = -1, afterKey = ''; ; ) {
      const page = this.db.all<any>(
        `SELECT * FROM (
           SELECT p.played_at AS at, p.track_id AS k, p.client, t.title, al.title AS album, t.duration_ms AS durationMs, t.mbid AS recordingMbid,
                  NULL AS releaseMbid, ${artistsOf} AS credits, NULL AS artist, NULL AS names, NULL AS mbids,
                  (SELECT name FROM artists WHERE id = al.artist_id) AS albumArtist
           FROM plays p JOIN tracks t ON t.id = p.track_id JOIN albums al ON al.id = t.album_id WHERE p.user_id = ?
           UNION ALL
           SELECT played_at, match_key, client, title, album, duration_ms, recording_mbid, release_mbid, NULL, artist, artists, artist_mbids, ''
           FROM unmatched_plays WHERE user_id = ?)
         WHERE at > ? OR (at = ? AND k > ?) ORDER BY at, k LIMIT 1000`,
        userId, userId, after, after, afterKey,
      );
      if (!page.length) return;
      for (const r of page) {
        const credits = r.credits ? (JSON.parse(r.credits) as { name: string; mbid: string | null }[]) : null;
        const artists = credits ? credits.map((c) => c.name) : (JSON.parse(r.names) as string[]);
        yield {
          at: r.at, client: r.client, title: r.title, album: r.album, durationMs: r.durationMs, recordingMbid: r.recordingMbid, releaseMbid: r.releaseMbid,
          artist: r.artist ?? artists.join(', '), artists,
          artistMbids: credits ? credits.map((c) => c.mbid ?? '') : (JSON.parse(r.mbids) as string[]),
          albumArtist: r.albumArtist ?? '',
        };
      }
      after = page[page.length - 1].at;
      afterKey = page[page.length - 1].k;
    }
  }

  private static listenbrainz(r: Row): string {
    const mbids = r.artistMbids.filter(Boolean);
    return JSON.stringify({
      listened_at: Math.floor(r.at / 1000),
      track_metadata: {
        artist_name: r.artist, track_name: r.title, ...(r.album && { release_name: r.album }),
        additional_info: {
          ...(r.recordingMbid && { recording_mbid: r.recordingMbid }), ...(r.releaseMbid && { release_mbid: r.releaseMbid }),
          ...(mbids.length && { artist_mbids: mbids }), ...(r.durationMs && { duration_ms: r.durationMs }), ...(r.client && { submission_client: r.client }),
        },
      },
    });
  }

  /** One listen per line, as ListenBrainz takes them. */
  *exportLines(userId: string): Generator<string> {
    for (const r of this.rows(userId)) yield `${History.listenbrainz(r)}\n`;
  }

  /** As ListenBrainz's own export: a file per month, listens/YYYY/MM.jsonl. */
  *exportMonths(userId: string): Generator<ZipFile> {
    let name = '';
    let parts: string[] = [];
    for (const r of this.rows(userId)) {
      const d = new Date(r.at);
      const month = `listens/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`;
      if (month !== name && parts.length) {
        yield { name, data: Buffer.from(parts.join('')) };
        parts = [];
      }
      name = month;
      parts.push(`${History.listenbrainz(r)}\n`);
    }
    if (parts.length) yield { name, data: Buffer.from(parts.join('')) };
  }

  /** Koito's export format. */
  *exportKoito(userId: string): Generator<string> {
    const user = this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', userId)?.name ?? '';
    yield `{"version":"1","exported_at":${JSON.stringify(new Date(this.now()).toISOString())},"user":${JSON.stringify(user)},"listens":[`;
    const alias = (name: string) => [{ alias: name, source: 'Canonical', is_primary: true }];
    let first = true;
    for (const r of this.rows(userId)) {
      const listen = {
        listened_at: new Date(r.at).toISOString(), ...(r.client && { client: r.client }),
        track: { mbid: r.recordingMbid, duration: Math.round(r.durationMs / 1000), aliases: alias(r.title) },
        album: { image_url: '', mbid: r.releaseMbid, aliases: alias(r.album ?? ''), various_artists: /^(various artists|various)$/i.test(r.albumArtist) },
        artists: r.artists.map((name, i) => ({ image_url: '', mbid: r.artistMbids[i] || null, is_primary: i === 0, aliases: alias(name) })),
      };
      yield `${first ? '' : ','}${JSON.stringify(listen)}`;
      first = false;
    }
    yield ']}';
  }
}
