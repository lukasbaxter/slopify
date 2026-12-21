import { z } from 'zod';
import { Timestamp } from './common.ts';
import { route } from './route.ts';

const TrackParams = z.object({ id: z.string() });
const Audio = { ticket: true, produces: 'audio/*', response: z.unknown() } as const;
const Playlist = { ticket: true, produces: 'application/vnd.apple.mpegurl', response: z.unknown() } as const;

/** A stream quality: "aac-96", "aac-160", "aac-320", or "alac" (lossless). */
/**
 * Volume normalisation applied by the server, for players that cannot scale
 * audio themselves: "track" levels each song, "album" keeps an album's own
 * balance. Lossless streams are never changed.
 */
export const Normalize = z.enum(['track', 'album']).meta({ id: 'Normalize' });

export const StreamProfile = z.enum(['aac-96', 'aac-160', 'aac-320', 'alac']).meta({ id: 'StreamProfile' });

export const playbackRoutes = {
  streamTicket: route({
    id: 'createStreamTicket',
    method: 'POST',
    path: '/stream/ticket',
    access: 'user',
    summary:
      'A ticket for media addresses. Players that cannot send the Authorization header add "?t=<ticket>" ' +
      'to stream, download and playlist addresses instead. It opens nothing else and ends after a day.',
    response: z.object({ ticket: z.string(), expiresAt: Timestamp }),
  }),

  streamOriginal: route({
    id: 'streamOriginal',
    method: 'GET',
    path: '/stream/:id',
    access: 'user',
    summary: 'The original file, with byte ranges',
    params: TrackParams,
    query: z.object({
      chunk: z.coerce.number().int().min(0).optional()
        .describe('1: answer open-ended ranges in 2 MiB pieces. Any other number: that many bytes.'),
    }),
    ...Audio,
  }),
  streamMp3: route({
    id: 'streamMp3',
    method: 'GET',
    path: '/stream/:id/mp3',
    access: 'user',
    summary: 'A live MP3 encode from a position: for browsers without HLS, and for speakers',
    params: TrackParams,
    query: z.object({
      bitrate: z.coerce.number().int().optional().describe('Bits per second, 64000 to 320000'),
      startAt: z.coerce.number().min(0).optional().describe('Seconds'),
    }),
    ...Audio,
  }),
  streamNamed: route({
    id: 'streamNamed',
    method: 'GET',
    path: '/stream/:id/track.:ext',
    access: 'user',
    summary:
      'The same streams under a file name, for speakers that pick their decoder from the extension. ' +
      'track.mp3 is the MP3 encode unless the file is an MP3 and no bitrate or start is given; ' +
      'any other extension is the original file.',
    params: z.object({ id: z.string(), ext: z.string().max(8) }),
    query: z.object({
      bitrate: z.coerce.number().int().optional(),
      startAt: z.coerce.number().min(0).optional(),
      chunk: z.coerce.number().int().min(0).optional(),
    }),
    ...Audio,
  }),
  download: route({
    id: 'downloadTrack',
    method: 'GET',
    path: '/download/:id',
    access: 'user',
    summary: 'Save a song: the original file, or converted',
    params: TrackParams,
    query: z.object({
      format: z.enum(['original', 'flac', 'mp3', 'aac', 'ogg']).default('original'),
      name: z.string().max(200).optional().describe('File name without extension. Default "Artist - Title".'),
    }),
    ...Audio,
  }),

  hlsMaster: route({
    id: 'getHlsMaster',
    method: 'GET',
    path: '/stream/:id/hls/master.m3u8',
    access: 'user',
    summary: 'Adaptive stream: starts at the lowest quality and climbs to `max` as the connection allows',
    params: TrackParams,
    query: z.object({ max: StreamProfile.default('aac-320'), norm: Normalize.optional() }),
    ...Playlist,
  }),
  hlsPlaylist: route({
    id: 'getHlsPlaylist',
    method: 'GET',
    path: '/stream/:id/hls/:variant/index.m3u8',
    access: 'user',
    summary: 'The segments of one quality. Always a complete playlist, also while it is still being encoded.',
    params: z.object({ id: z.string(), variant: z.string().max(24) }),
    query: z.object({
      abr: z.string().optional().describe('Set by the master playlist: this is a step inside an adaptive stream'),
      pre: z.string().optional().describe('Set by a client preparing a song ahead of time'),
    }),
    ...Playlist,
  }),
  hlsSegment: route({
    id: 'getHlsSegment',
    method: 'GET',
    path: '/stream/:id/hls/:variant/:segment',
    access: 'user',
    summary: 'One segment',
    params: z.object({ id: z.string(), variant: z.string().max(24), segment: z.string().max(16) }),
    ...Audio,
  }),
  streamWhole: route({
    id: 'streamWhole',
    method: 'GET',
    path: '/stream/:id/whole/:variant',
    access: 'user',
    summary: 'One quality as a single .m4a file, for keeping offline. Not for lossless.',
    params: z.object({ id: z.string(), variant: z.string().max(24) }),
    query: z.object({ norm: Normalize.optional() }),
    ...Audio,
  }),
  warm: route({
    id: 'warmTracks',
    method: 'POST',
    path: '/stream/warm',
    access: 'user',
    summary: 'Prepare the next few songs so they start at once',
    body: z.object({
      ids: z.array(z.string()).max(10),
      profile: StreamProfile.optional().describe('Default: what this account last streamed at'),
      norm: Normalize.nullable().optional().describe('Default: as this account last streamed'),
    }),
    response: z.object({ queued: z.number().int(), active: z.number().int() }),
  }),
};
