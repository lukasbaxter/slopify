import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { routes, type Track } from '@slopify/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { forbidden, HttpError, notFound } from '../../core/errors.ts';
import { zipStored } from '../../share/zip.ts';
import type { Implement, Services } from '../app.ts';
import { attachment, collectionFiles, safeName } from '../collectionzip.ts';

/** A zip without the 64-bit extension holds just under 4 GB. */
const MAX_ZIP = 3.9 * 1024 ** 3;
const hash = (parts: unknown[]) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

export function registerOfflineRoutes(implement: Implement, { db, library, playlists, plays, sources, config, sessions, log }: Services) {
  /** Each song with what a device needs to tell whether its copy is still the right one. */
  const items = (tracks: Track[]) => {
    const facts = new Map<string, { quick_hash: string; size: number; lyrics_at: number | null }>();
    for (let i = 0; i < tracks.length; i += 500) {
      const ids = tracks.slice(i, i + 500).map((t) => t.id);
      for (const row of db.all<{ id: string; quick_hash: string; size: number; lyrics_at: number | null }>(
        `SELECT t.id, t.quick_hash, t.size, (SELECT l.updated_at FROM lyrics l WHERE l.track_id = t.id) AS lyrics_at
         FROM tracks t WHERE t.id IN (${ids.map(() => '?').join(',')})`, ...ids)) facts.set(row.id, row);
    }
    return tracks.map((track) => {
      const f = facts.get(track.id)!;
      return {
        track,
        version: hash([f.quick_hash, f.size, track.title, track.artists.map((a) => a.name), track.album.title, track.trackNo, track.discNo, track.art, f.lyrics_at]),
        fileSize: f.size,
        lyrics: f.lyrics_at !== null,
      };
    });
  };
  /** Answers 304 when the caller already has this version. */
  const unchanged = (req: FastifyRequest, reply: FastifyReply, version: string): boolean => {
    const etag = `"${version}"`;
    reply.header('etag', etag).header('cache-control', 'private, no-cache');
    const have = String(req.headers['if-none-match'] ?? '').split(',').map((s) => s.trim().replace(/^W\//, ''));
    if (!have.includes(etag) && !have.includes(version)) return false;
    reply.code(304).send();
    return true;
  };
  const collection = (userId: string, kind: 'album' | 'playlist', id: string) => {
    if (kind === 'album') {
      const album = library.album(id);
      return { kind, id, name: album.title, art: album.art, tracks: album.tracks };
    }
    const playlist = playlists.get(userId, id);
    return { kind, id, name: playlist.name, art: playlist.art, tracks: playlist.items.map((i) => i.track) };
  };

  implement(routes.offlineStatus, () => ({ downloads: config.downloads, serverTime: sessions.clock() }));

  implement(routes.offlineTrack, ({ params, req, reply }) => {
    const [item] = items([library.track(params.id)]);
    // Already answered (304): there is nothing more to send.
    if (unchanged(req, reply, item!.version)) return reply as never;
    return item!;
  });

  implement(routes.offlineCollection, ({ user, params, req, reply }) => {
    const { tracks, ...about } = collection(user.id, params.kind, params.id);
    const list = items(tracks);
    const version = hash([about.kind, about.id, about.name, about.art, list.map((i) => [i.track.id, i.version])]);
    if (unchanged(req, reply, version)) return reply as never;
    return { ...about, version, items: list };
  });

  implement(routes.recordPlays, ({ user, body }) => ({
    results: body.plays.map((play) => {
      const id = play.id && { id: play.id };
      const track = db.get<{ duration_ms: number }>('SELECT duration_ms FROM tracks WHERE id = ?', play.trackId);
      if (!track) return { ...id, status: 'rejected' as const, reason: 'unknown_track' as const };
      // Five minutes of slack for a wrong length in the file's tags.
      if ((play.listenedMs ?? 0) > track.duration_ms + 5 * 60_000) return { ...id, status: 'rejected' as const, reason: 'listened_longer_than_the_song' as const };
      return { ...id, status: plays.record(user.id, play) ? ('recorded' as const) : ('duplicate' as const) };
    }),
  }));

  const zip = async (reply: FastifyReply, about: { kind: 'album' | 'playlist'; name: string; tracks: Track[] }) => {
    if (!config.downloads) throw forbidden('downloads_off', 'Downloading is turned off on this server');
    const { files, total } = await collectionFiles(sources, { kind: about.kind, title: about.name, tracks: about.tracks }, { playlistFile: true });
    if (!files.length) throw notFound('song to download');
    if (total > MAX_ZIP) throw new HttpError(413, 'too_large', 'This is too large for one zip file. Download the songs one by one.');
    reply.header('content-disposition', attachment(`${safeName(about.name)}.zip`)).header('cache-control', 'private, no-store').type('application/zip');
    const body = Readable.from(zipStored(files));
    body.on('error', (err) => log(`zip: ${err.message}`));
    return reply.send(body);
  };
  implement(routes.albumZip, ({ user, params, reply }) => zip(reply, collection(user.id, 'album', params.id)));
  implement(routes.playlistZip, ({ user, params, reply }) => zip(reply, collection(user.id, 'playlist', params.id)));
}
