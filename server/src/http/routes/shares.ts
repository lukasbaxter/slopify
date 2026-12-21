import fsp from 'node:fs/promises';
import { Readable } from 'node:stream';
import { routes } from '@slopify/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError, notFound, tooMany } from '../../core/errors.ts';
import { Gate, RateLimit } from '../../core/limits.ts';
import { Busy } from '../../playback/ffmpeg.ts';
import { AUDIO_MIME, sendRanged } from '../../playback/files.ts';
import { searchLinks, UNLOCK_MS, type ShareRow } from '../../share/shares.ts';
import { zipStored } from '../../share/zip.ts';
import type { Implement, Services } from '../app.ts';

const OK = { ok: true } as const;
/** What a visitor without the untouched file is sent when the song is lossless. */
const STREAM_PROFILE = 'aac-320';
const LOSSLESS_EXT = new Set(['.flac', '.wav', '.aiff', '.aif', '.ape', '.alac', '.wv', '.dsf']);

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'audio';
const attachment = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

function cookiesOf(req: FastifyRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function registerShareRoutes(implement: Implement, services: Services) {
  const { shares, library, lyrics, sources, transcoder, config, log } = services;
  const now = () => services.sessions.clock();
  const unlockTries = new RateLimit(10, 60_000, now);
  const streams = new Gate(8, 3);
  const downloads = new Gate(2, 1);

  implement(routes.shares, ({ user }) => shares.list(user.id));
  implement(routes.createShare, ({ user, body }) => shares.create(user.id, body));
  implement(routes.updateShare, ({ user, params, body }) => shares.update(user, params.id, body));
  implement(routes.deleteShare, ({ user, params }) => (shares.delete(user, params.id), OK));
  implement(routes.allShares, ({ query }) => shares.listAll(query));

  /** Nothing a visitor is sent may be kept, indexed, framed or passed on as a referrer. */
  const guarded = (reply: FastifyReply) =>
    reply
      .header('x-robots-tag', 'noindex, nofollow')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .header('x-frame-options', 'DENY')
      .header('cache-control', 'no-store');
  const open = (req: FastifyRequest, reply: FastifyReply, token: string, options?: { streaming?: boolean }): ShareRow => {
    guarded(reply);
    return shares.open(token, cookiesOf(req), options);
  };
  const sourceOf = async (trackId: string) => {
    const source = await sources.find(trackId);
    if (!source) throw notFound('link');
    return source;
  };
  /** Takes a place in a gate for as long as the answer is being sent. */
  const enter = (gate: Gate, req: FastifyRequest, reply: FastifyReply, retryAfter: number) => {
    const leave = gate.enter(req.ip);
    if (!leave) {
      reply.header('retry-after', retryAfter);
      throw tooMany('Too much is being sent at once. Try again in a moment.');
    }
    reply.raw.on('close', leave);
    return leave;
  };

  implement(routes.publicShare, ({ params, req, reply }) => shares.view(open(req, reply, params.token)));

  implement(routes.unlockShare, async ({ params, body, req, reply }) => {
    guarded(reply);
    if (!unlockTries.allow(req.ip)) {
      reply.header('retry-after', 60);
      throw tooMany('Too many tries. Wait a minute.');
    }
    const row = shares.open(params.token, {}, { unlocking: true });
    if (row.password_hash && !(await shares.unlock(row, body.password))) throw new HttpError(401, 'wrong_password', 'That is not the password');
    if (row.password_hash) {
      const cookie = shares.cookie(row);
      // For this link's addresses only, and never sent along from another site.
      reply.header(
        'set-cookie',
        `${cookie.name}=${cookie.value}; Path=/; Max-Age=${UNLOCK_MS / 1000}; HttpOnly; SameSite=Strict${req.protocol === 'https' ? '; Secure' : ''}`,
      );
    }
    return OK;
  });

  implement(routes.publicShareLyrics, async ({ params, req, reply }) => {
    const row = open(req, reply, params.token);
    shares.has(row, params.trackId);
    // What the server already has; a stranger does not make it go and look anything up.
    const found = await lyrics.get(params.trackId, { localOnly: true });
    if (!found) throw notFound('lyrics');
    return found;
  });

  implement(routes.publicShareLinks, ({ params, req, reply }) => {
    const row = open(req, reply, params.token);
    shares.has(row, params.trackId);
    const track = library.track(params.trackId);
    return searchLinks({ title: track.title, artist: track.artists[0]?.name ?? '', album: track.album.title });
  });

  implement(routes.publicSharePlay, async ({ params, req, reply }) => {
    const row = open(req, reply, params.token);
    const play = shares.startPlay(row, params.trackId);
    const source = await sourceOf(params.trackId);
    const base = `/api/v1/public/shares/${row.token}/tracks/${params.trackId}/stream?play=${play}`;
    return { stream: base, original: row.allow_original && LOSSLESS_EXT.has(source.ext) ? `${base}&original=1` : null };
  });

  implement(routes.publicShareStream, async ({ params, query, req, reply }) => {
    const row = open(req, reply, params.token, { streaming: true });
    shares.has(row, params.trackId);
    shares.checkPlay(row, params.trackId, query.play);
    const source = await sourceOf(params.trackId);
    enter(streams, req, reply, 30);
    const asIs = () =>
      sendRanged(req.headers.range, reply, { path: source.path, size: source.size, type: AUDIO_MIME[source.ext] ?? 'application/octet-stream' }, { cache: 'no-store' });
    // A compressed file is sent as it is. A lossless one too, when the link
    // allows it and it was asked for; otherwise a compressed copy is made.
    if (!LOSSLESS_EXT.has(source.ext) || (query.original === '1' && row.allow_original)) return asIs();
    try {
      await transcoder.ensure(params.trackId, STREAM_PROFILE, { background: false, deadlineMs: Math.max(60_000, 3 * source.durationMs) });
      await transcoder.whenFinished(params.trackId, STREAM_PROFILE);
      const file = await transcoder.whole(params.trackId, STREAM_PROFILE);
      transcoder.touch(params.trackId, STREAM_PROFILE);
      return sendRanged(req.headers.range, reply, { path: file, size: (await fsp.stat(file)).size, type: 'audio/mp4' }, { cache: 'no-store' });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      log(`share stream ${params.trackId}: ${(err as Error).message}`);
      throw new HttpError(503, err instanceof Busy ? 'busy' : 'transcode_failed', 'This song could not be prepared. Try again in a moment.');
    }
  });

  const allowDownload = (row: ShareRow) => {
    if (!row.allow_download) throw new HttpError(403, 'downloads_off', 'This link does not allow downloads');
  };
  const fileName = (t: { trackNo: number | null; discNo: number | null; title: string }, ext: string, withDisc: boolean) => {
    const number = t.trackNo === null ? '' : `${withDisc ? `${t.discNo ?? 1}-` : ''}${String(t.trackNo).padStart(2, '0')} `;
    return `${number}${safeName(t.title)}${ext}`;
  };

  implement(routes.publicShareDownload, async ({ params, req, reply }) => {
    const row = open(req, reply, params.token);
    shares.has(row, params.trackId);
    allowDownload(row);
    const source = await sourceOf(params.trackId);
    enter(downloads, req, reply, 60);
    reply.header('content-disposition', attachment(fileName(library.track(params.trackId), source.ext, false)));
    return sendRanged(undefined, reply, { path: source.path, size: source.size, type: AUDIO_MIME[source.ext] ?? 'application/octet-stream' }, { cache: 'no-store' });
  });

  implement(routes.publicShareZip, async ({ params, req, reply }) => {
    const row = open(req, reply, params.token);
    allowDownload(row);
    const about = shares.view(row);
    const files: { name: string; path: string }[] = [];
    const names = new Set<string>();
    let total = 0;
    const manyDiscs = new Set(about.tracks.map((t) => t.discNo ?? 1)).size > 1;
    for (const [i, track] of about.tracks.entries()) {
      const source = await sources.find(track.id);
      if (!source) continue;
      total += source.size;
      // In a playlist the songs are numbered by their place in it.
      const numbered = row.kind === 'playlist' ? { ...track, trackNo: i + 1, discNo: null } : track;
      let name = fileName(numbered, source.ext, row.kind === 'album' && manyDiscs);
      for (let n = 2; names.has(name.toLowerCase()); n++) name = fileName({ ...numbered, title: `${track.title} (${n})` }, source.ext, row.kind === 'album' && manyDiscs);
      names.add(name.toLowerCase());
      files.push({ name: `${safeName(about.title)}/${name}`, path: source.path });
    }
    if (!files.length) throw notFound('link');
    if (total > config.shareMaxZipBytes) throw new HttpError(413, 'too_large', 'This is too large to download as one file. Download the songs one by one.');
    enter(downloads, req, reply, 60);
    reply.header('content-disposition', attachment(`${safeName(about.title)}.zip`)).type('application/zip');
    const body = Readable.from(zipStored(files));
    body.on('error', (err) => log(`share zip: ${err.message}`));
    return reply.send(body);
  });
}
