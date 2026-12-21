import fsp from 'node:fs/promises';
import { routes } from '@slopify/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { forbidden, HttpError, notFound } from '../../core/errors.ts';
import { Busy, ffmpeg } from '../../playback/ffmpeg.ts';
import { AUDIO_MIME, chunkSize, sendRanged } from '../../playback/files.ts';
import {
  isLossless, knownProfile, LADDER, masterPlaylist, parseVariant, START_PROFILE,
  syntheticPlaylist, variantName, withQuery,
} from '../../playback/profiles.ts';
import type { GainMode } from '../../playback/loudness.ts';
import type { Source } from '../../playback/sources.ts';
import type { Implement, Services } from '../app.ts';

const busy = () => new HttpError(503, 'busy', 'The server is busy preparing other songs. Try again in a moment.');
const failed = () => new HttpError(503, 'transcode_failed', 'This song could not be prepared');

/** File name safe on every system. */
const safeName = (s: string) =>
  s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120);

/** Content-Disposition that carries a non-ASCII name correctly. */
const attachment = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const DOWNLOAD_FORMATS = {
  flac: { args: ['-c:a', 'flac', '-f', 'flac'], mime: 'audio/flac' },
  mp3: { args: ['-c:a', 'libmp3lame', '-b:a', '320k', '-f', 'mp3'], mime: 'audio/mpeg' },
  aac: { args: ['-c:a', 'aac', '-b:a', '256k', '-f', 'adts'], mime: 'audio/aac' },
  ogg: { args: ['-c:a', 'libvorbis', '-b:a', '320k', '-f', 'ogg'], mime: 'audio/ogg' },
};

export function registerPlaybackRoutes(implement: Implement, services: Services) {
  const { sources, transcoder, tickets, pool, loudness, log } = services;

  const sourceOf = async (id: string): Promise<Source> => {
    const source = await sources.find(id);
    if (!source) throw notFound('track');
    return source;
  };
  /** The "t=<ticket>" a request came with, to pass on in the addresses a playlist lists. */
  const ticketQuery = (req: FastifyRequest) => (req.ticket ? `t=${encodeURIComponent(req.ticket)}` : '');
  // An encode may run three times the song's length (a minute at least)
  // before it is taken for stuck.
  const deadline = (source: Source) => Math.max(60_000, 3 * source.durationMs);
  /** What each account last streamed at, and how levelled: what its upcoming songs are prepared in. */
  const last = new Map<string, { profile: string; norm: GainMode | null }>();

  /**
   * Variants with a gain are made only at gains the server itself chose,
   * so nobody can fill the cache with arbitrary ones. Chosen means: the
   * song's track or album gain now, or one handed out in a master playlist
   * a little earlier (a song measured again meanwhile must not turn the
   * stream someone is listening to into a 404).
   */
  const handedOut = new Map<string, number>();
  const handOut = (id: string, variant: string) => {
    if (handedOut.size > 5000) handedOut.clear();
    handedOut.set(`${id}/${variant}`, Date.now());
  };
  const gainAllowed = (id: string, variant: string, gain: number) => {
    if (!gain) return true;
    const g = loudness.gains(id);
    if (g && (gain === g.track || gain === g.album)) return true;
    return Date.now() - (handedOut.get(`${id}/${variant}`) ?? 0) < 6 * 3_600_000;
  };
  /** The variant to encode for a song at a quality: with its gain when levelling is on and the song is measured. */
  const variantFor = (id: string, profile: string, norm: GainMode | null) =>
    norm && !isLossless(profile) ? variantName(profile, loudness.gainFor(id, norm)) : profile;

  implement(routes.streamTicket, ({ tokenId }) => tickets.issue(tokenId));

  const original = (req: FastifyRequest, reply: FastifyReply, source: Source) =>
    sendRanged(
      req.headers.range, reply,
      { path: source.path, size: source.size, type: AUDIO_MIME[source.ext] ?? 'application/octet-stream' },
      { chunk: chunkSize(req.query) },
    );

  /**
   * ffmpeg's output sent as it is made. One encode per listener, counted
   * against the same limit as every other ffmpeg.
   */
  const live = async (reply: FastifyReply, what: string, args: string[], type: string) => {
    const slot = await pool.acquire('live', 15_000).catch(() => {
      throw busy();
    });
    const process = ffmpeg([...args, 'pipe:1'], { output: 'pipe' });
    process.stderr?.resume();
    process.on('exit', () => slot.release());
    // Without a handler, a failed start would be an uncaught error and stop the server.
    process.on('error', (err) => {
      slot.release();
      log(`${what}: ffmpeg: ${err.message}`);
      process.stdout?.destroy(err);
    });
    reply.raw.on('close', () => process.kill('SIGKILL'));
    // Nothing is answered until ffmpeg has produced its first bytes: an
    // encode that fails at once is a 503, not an empty "200 OK".
    const stdout = process.stdout!;
    const first = await new Promise<Buffer | null>((resolve) => {
      stdout.once('data', (chunk: Buffer) => {
        stdout.pause();
        resolve(chunk);
      });
      process.once('close', () => resolve(null));
    });
    if (!first) throw failed();
    stdout.unshift(first);
    reply.header('cache-control', 'no-store').header('accept-ranges', 'none').type(type);
    return reply.send(stdout);
  };

  const mp3 = (reply: FastifyReply, id: string, source: Source, query: { bitrate?: number; startAt?: number }) => {
    const kbps = Math.min(320, Math.max(64, Math.round((query.bitrate ?? 320_000) / 1000)));
    return live(reply, `mp3 ${id}`, [
      ...(query.startAt ? ['-ss', String(query.startAt)] : []),
      '-i', source.path, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-ac', '2',
      '-f', 'mp3', '-id3v2_version', '0', '-write_xing', '0',
    ], 'audio/mpeg');
  };

  implement(routes.streamOriginal, async ({ params, req, reply }) => original(req, reply, await sourceOf(params.id)));

  implement(routes.streamMp3, async ({ params, query, reply }) => mp3(reply, params.id, await sourceOf(params.id), query));

  implement(routes.streamNamed, async ({ params, query, req, reply }) => {
    const source = await sourceOf(params.id);
    const wantsEncode = query.bitrate !== undefined || query.startAt !== undefined || source.ext !== '.mp3';
    return params.ext === 'mp3' && wantsEncode ? mp3(reply, params.id, source, query) : original(req, reply, source);
  });

  implement(routes.download, async ({ params, query, reply }) => {
    if (!services.config.downloads) throw forbidden('downloads_off', 'Downloading is turned off on this server');
    const source = await sourceOf(params.id);
    const base = safeName(query.name ?? '') || safeName(`${source.artist} - ${source.title}`);
    if (query.format === 'original') {
      reply.header('content-disposition', attachment(`${base}${source.ext}`));
      return sendRanged(
        undefined, reply,
        { path: source.path, size: source.size, type: AUDIO_MIME[source.ext] ?? 'application/octet-stream' },
        { cache: 'private, no-store' },
      );
    }
    const format = DOWNLOAD_FORMATS[query.format];
    reply.header('content-disposition', attachment(`${base}.${query.format}`));
    return live(reply, `download ${params.id}`, ['-i', source.path, '-map', '0:a:0', '-vn', ...format.args], format.mime);
  });

  implement(routes.hlsMaster, async ({ params, query, user, req, reply }) => {
    await sourceOf(params.id);
    const norm = isLossless(query.max) ? null : (query.norm ?? null);
    last.set(user.id, { profile: query.max, norm });
    const gain = norm ? loudness.gainFor(params.id, norm) : 0;
    // Not measured yet: it plays as it is now, and is measured for next time.
    if (norm && gain === null) loudness.measureSoon(params.id);
    if (gain) for (const [profile] of LADDER) handOut(params.id, variantName(profile, gain));
    reply.header('cache-control', 'no-store').type('application/vnd.apple.mpegurl');
    return reply.send(masterPlaylist(query.max, gain, ticketQuery(req)));
  });

  implement(routes.hlsPlaylist, async ({ params, query, user, req, reply }) => {
    const variant = parseVariant(params.variant);
    if (!variant || !gainAllowed(params.id, params.variant, variant.gain)) throw notFound('quality');
    const source = await sourceOf(params.id);
    // A step down inside an adaptive stream is not the quality they chose.
    if (!query.abr && !query.pre && knownProfile(params.variant)) last.set(user.id, { profile: params.variant, norm: null });
    // A song being waited for is one asked for by a player at the quality
    // every start lands on (or lossless, its only quality). A client
    // preparing ahead (?pre) and the climb to a higher quality run at low
    // priority and never take a foreground place.
    const foreground = !query.pre && (!query.abr || isLossless(variant.profile) || variant.profile === START_PROFILE);
    const options = { background: !foreground, deadlineMs: deadline(source) };
    let body: string;
    try {
      let index = await transcoder.ensure(params.id, params.variant, options);
      body = await fsp.readFile(index, 'utf8').catch(async (err) => {
        // The size limit can delete a finished variant between finding it
        // and reading it: then it is made again, once.
        if (err?.code !== 'ENOENT') throw err;
        index = await transcoder.ensure(params.id, params.variant, options);
        return fsp.readFile(index, 'utf8');
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      log(`hls ${params.id}:${params.variant}: ${(err as Error).message}`);
      throw err instanceof Busy ? busy() : failed();
    }
    if (body.includes('#EXT-X-ENDLIST')) {
      transcoder.touch(params.id, params.variant);
    } else {
      // Still encoding: answer with the complete playlist it is going to be.
      body = syntheticPlaylist(source.durationMs, source.sampleRate, variant.profile) ?? body;
    }
    reply.header('cache-control', 'no-store').type('application/vnd.apple.mpegurl');
    return reply.send(withQuery(body, ticketQuery(req)));
  });

  implement(routes.hlsSegment, async ({ params, reply }) => {
    const { id, variant, segment } = params;
    if (!/^[\w-]{16}$/.test(id) || !parseVariant(variant) || !/^(?:s\d{4}\.(?:ts|m4s)|init\.mp4)$/.test(segment)) {
      throw notFound('segment');
    }
    const file = await transcoder.segment(id, variant, segment);
    if (!file) throw notFound('segment');
    const { size } = await fsp.stat(file);
    // Never changes once written, so players may keep it.
    reply
      .header('cache-control', 'private, max-age=604800, immutable')
      .header('content-length', size)
      .type(segment.endsWith('.ts') ? 'video/mp2t' : segment === 'init.mp4' ? 'video/mp4' : 'video/iso.segment');
    return reply.send((await fsp.open(file)).createReadStream());
  });

  implement(routes.streamWhole, async ({ params, query, req, reply }) => {
    const asked = parseVariant(params.variant);
    if (!asked || !gainAllowed(params.id, params.variant, asked.gain)) throw notFound('quality');
    // Lossless is fragmented MP4 segments; the one-file join is for AAC.
    if (isLossless(asked.profile)) throw notFound('single file for lossless');
    const source = await sourceOf(params.id);
    // "?norm=" on a plain quality: the server picks the gain.
    if (query.norm && !asked.gain) params = { ...params, variant: variantFor(params.id, asked.profile, query.norm) };
    let file: string;
    try {
      // Asked for ahead of time (the next song): never a foreground place.
      await transcoder.ensure(params.id, params.variant, { background: true, deadlineMs: deadline(source) });
      await transcoder.whenFinished(params.id, params.variant);
      if (!transcoder.isDone(params.id, params.variant)) throw failed();
      file = await transcoder.whole(params.id, params.variant);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      log(`whole ${params.id}:${params.variant}: ${(err as Error).message}`);
      throw err instanceof Busy ? busy() : failed();
    }
    transcoder.touch(params.id, params.variant);
    const { size } = await fsp.stat(file);
    return sendRanged(req.headers.range, reply, { path: file, size, type: 'audio/mp4' }, { cache: 'private, max-age=86400, immutable' });
  });

  implement(routes.warm, ({ body, user }) => {
    const before = last.get(user.id);
    const profile = body.profile ?? before?.profile ?? 'aac-320';
    const norm = isLossless(profile) ? null : body.norm !== undefined ? body.norm : (before?.norm ?? null);
    // The starting quality of every song first (that is what a skip lands
    // on), then the quality each one climbs to.
    const steps = profile === START_PROFILE || isLossless(profile) ? [profile] : [START_PROFILE, profile];
    const ids = body.ids.filter((id) => /^[\w-]{16}$/.test(id));
    const prepare = (list: string[]) =>
      transcoder.warm(steps.flatMap((step) => list.map((id) => ({ id, variant: variantFor(id, step, norm) }))));
    // A song not measured yet is measured first, then prepared at its gain:
    // prepared without, it would be made twice.
    const ready = norm ? ids.filter((id) => loudness.isMeasured(id)) : ids;
    for (const id of ids) if (!ready.includes(id)) loudness.measureSoon(id, () => prepare([id]));
    prepare(ready);
    return transcoder.warmLoad;
  });
}
