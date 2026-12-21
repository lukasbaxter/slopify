// Public links: a song, an album or one of your playlists, playable by
// anyone who has the link, without an account. Every link ends by a date.
import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { Track } from './library.ts';
import { Lyrics } from './lyrics.ts';
import { route } from './route.ts';

const ShareKind = z.enum(['track', 'album', 'playlist']);

export const Share = z
  .object({
    id: z.string(),
    url: z.string().describe('The link to hand out. A full address when the server knows its public address (PUBLIC_URL), else a path.'),
    token: z.string(),
    kind: ShareKind,
    itemId: z.string(),
    title: z.string().nullable().describe('What is shared. Null: it is no longer in the library; the link shows nothing.'),
    subtitle: z.string().nullable(),
    art: z.string().nullable(),
    description: z.string(),
    createdAt: Timestamp,
    expiresAt: Timestamp,
    allowDownload: z.boolean(),
    allowOriginal: z.boolean().describe('Visitors may stream the untouched lossless file, not only a compressed copy'),
    hasPassword: z.boolean(),
    maxPlays: z.number().int().nullable(),
    playCount: z.number().int(),
    viewCount: z.number().int(),
    lastAccessedAt: Timestamp.nullable(),
    owner: z.object({ id: z.string(), name: z.string() }),
  })
  .meta({ id: 'Share' });

const Options = {
  description: z.string().max(500).optional(),
  expiresAt: Timestamp.optional().describe('Default: in the days set in the account setting shareDefaults.expiryDays, else 7'),
  allowDownload: z.boolean().optional(),
  allowOriginal: z.boolean().optional(),
  password: z.string().max(256).nullable().optional().describe('Empty or null: no password'),
  maxPlays: z.number().int().min(1).nullable().optional(),
};

/** What a visitor is told about a link. */
export const PublicShare = z
  .object({
    kind: ShareKind,
    title: z.string(),
    subtitle: z.string().nullable(),
    art: z.string().nullable(),
    description: z.string(),
    sharedBy: z.string().nullable().describe('Null when the owner chose not to be named'),
    expiresAt: Timestamp,
    allowDownload: z.boolean(),
    allowOriginal: z.boolean(),
    tracks: z.array(Track),
  })
  .meta({ id: 'PublicShare' });

const IdParams = z.object({ id: z.string() });
const TokenParams = z.object({ token: z.string().max(64) });
const TrackParams = z.object({ token: z.string().max(64), trackId: z.string().max(64) });
const changes = 'shares';

export const shareRoutes = {
  shares: route({ id: 'listShares', method: 'GET', path: '/shares', access: 'user', summary: 'Your public links, newest first', response: z.array(Share) }),
  createShare: route({
    id: 'createShare', method: 'POST', path: '/shares', access: 'user', changes,
    summary: 'Make a public link to a song, an album or one of your playlists',
    body: z.object({ kind: ShareKind, itemId: z.string().max(64), ...Options }),
    response: Share,
  }),
  updateShare: route({
    id: 'updateShare', method: 'PATCH', path: '/shares/:id', access: 'user', changes,
    summary: 'Change a link of yours (an admin: anyone\'s)',
    params: IdParams, body: z.object(Options), response: Share,
  }),
  deleteShare: route({
    id: 'deleteShare', method: 'DELETE', path: '/shares/:id', access: 'user', changes,
    summary: 'End a link now. It stops working at once, also for anyone listening.',
    params: IdParams, response: Ok,
  }),
  allShares: route({
    id: 'listAllShares', method: 'GET', path: '/admin/shares', access: 'admin', summary: "Every account's public links",
    query: z.object({ userId: z.string().optional(), kind: ShareKind.optional() }),
    response: z.array(Share),
  }),

  // --- for visitors: no sign-in. A link that does not exist, has ended or has
  // --- used up its plays answers 404 in the same words, whichever it is.
  publicShare: route({
    id: 'getPublicShare', method: 'GET', path: '/public/shares/:token', access: 'public',
    summary: 'What a link shares. 401 "password_required" when it has a password that was not given yet.',
    params: TokenParams, response: PublicShare,
  }),
  unlockShare: route({
    id: 'unlockPublicShare', method: 'POST', path: '/public/shares/:token/unlock', access: 'public',
    summary: 'Give the password of a link. Sets a cookie that opens the link for four hours.',
    params: TokenParams, body: z.object({ password: z.string().max(256) }), response: Ok,
  }),
  publicShareLyrics: route({
    id: 'getPublicShareLyrics', method: 'GET', path: '/public/shares/:token/tracks/:trackId/lyrics', access: 'public',
    summary: 'Lyrics of a shared song, when the server has them',
    params: TrackParams, response: Lyrics,
  }),
  publicShareLinks: route({
    id: 'getPublicShareLinks', method: 'GET', path: '/public/shares/:token/tracks/:trackId/links', access: 'public',
    summary: 'Where else to find a shared song: a search for it on the streaming services',
    params: TrackParams,
    response: z.record(z.string(), z.object({ track: z.string(), album: z.string() })),
  }),
  publicSharePlay: route({
    id: 'playPublicShare', method: 'POST', path: '/public/shares/:token/tracks/:trackId/play', access: 'public',
    summary: 'A visitor presses play: counts as one play and gives the address to stream from',
    params: TrackParams,
    response: z.object({ stream: z.string(), original: z.string().nullable().describe('The untouched file, when the link allows it and it differs') }),
  }),
  publicShareStream: route({
    id: 'streamPublicShare', method: 'GET', path: '/public/shares/:token/tracks/:trackId/stream', access: 'public',
    summary: 'The audio, for a play that was started. Seeking is supported.',
    params: TrackParams,
    query: z.object({ play: z.string().max(64), original: z.enum(['0', '1']).default('0') }),
    produces: 'audio/*', response: z.any(),
  }),
  publicShareDownload: route({
    id: 'downloadPublicShareTrack', method: 'GET', path: '/public/shares/:token/tracks/:trackId/download', access: 'public',
    summary: 'A shared song as a file, when the link allows downloads',
    params: TrackParams, produces: 'audio/*', response: z.any(),
  }),
  publicShareZip: route({
    id: 'downloadPublicShare', method: 'GET', path: '/public/shares/:token/download', access: 'public',
    summary: 'A shared album or playlist as one zip file, when the link allows downloads',
    params: TokenParams, produces: 'application/zip', response: z.any(),
  }),
};
