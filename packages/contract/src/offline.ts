// Keeping music on a device: what an app needs to download an album or a
// playlist, to notice later what changed, and to hand in the plays made
// while it was offline. The files themselves come from GET /download/{id}
// and GET /stream/{id}/whole/{variant}.
import { z } from 'zod';
import { Track } from './library.ts';
import { PlayReport } from './listening.ts';
import { route } from './route.ts';

export const OfflineItem = z
  .object({
    track: Track,
    version: z.string().describe('Changes when the file, its tags, its picture or its lyrics change: download again'),
    fileSize: z.number().int().describe('Of the file as it is on the server'),
    lyrics: z.boolean().describe('Whether GET /tracks/{id}/lyrics has any'),
  })
  .meta({ id: 'OfflineItem' });

const notModified = 'Send the version (or ETag) you have as If-None-Match: the answer is 304 with no body when nothing changed.';

export const offlineRoutes = {
  offlineStatus: route({
    id: 'getOfflineStatus', method: 'GET', path: '/offline/status', access: 'user',
    summary: 'Whether this server lets songs be downloaded, and its clock',
    response: z.object({ downloads: z.boolean(), serverTime: z.number().int() }),
  }),
  offlineTrack: route({
    id: 'getOfflineTrack', method: 'GET', path: '/offline/tracks/:id', access: 'user',
    summary: `One song for keeping on a device. ${notModified}`,
    params: z.object({ id: z.string().max(64) }),
    response: OfflineItem,
  }),
  offlineCollection: route({
    id: 'getOfflineCollection', method: 'GET', path: '/offline/:kind/:id', access: 'user',
    summary:
      `An album or one of your playlists for keeping on a device: its songs in order, each with a version. ${notModified} ` +
      'A song that is no longer listed was removed: delete it from the device.',
    params: z.object({ kind: z.enum(['album', 'playlist']), id: z.string().max(64) }),
    response: z.object({
      kind: z.enum(['album', 'playlist']),
      id: z.string(),
      name: z.string(),
      art: z.string().nullable(),
      version: z.string().describe('Changes when the name, the picture, the order or any song changes'),
      items: z.array(OfflineItem),
    }),
  }),
  recordPlays: route({
    id: 'recordPlays', method: 'POST', path: '/plays/batch', access: 'user', changes: 'plays',
    summary: 'Hand in up to a hundred plays at once, e.g. those made offline. Each is answered by itself; sending one again does no harm.',
    body: z.object({ plays: z.array(PlayReport).min(1).max(100) }),
    response: z.object({
      results: z.array(z.object({
        id: z.string().optional().describe('The id the device gave the play, if it gave one'),
        status: z.enum(['recorded', 'duplicate', 'rejected']),
        reason: z.enum(['unknown_track', 'listened_longer_than_the_song']).optional(),
      })).describe('In the order sent'),
    }),
  }),
  albumZip: route({
    id: 'downloadAlbumZip', method: 'GET', path: '/albums/:id/zip', access: 'user', ticket: true,
    summary: 'An album as one zip: the files as they are, in order, with a playlist file. Up to about 3.9 GB.',
    params: z.object({ id: z.string().max(64) }),
    produces: 'application/zip', response: z.any(),
  }),
  playlistZip: route({
    id: 'downloadPlaylistZip', method: 'GET', path: '/playlists/:id/zip', access: 'user', ticket: true,
    summary: 'One of your playlists as one zip: the files as they are, numbered in playlist order, with a playlist file. Up to about 3.9 GB.',
    params: z.object({ id: z.string().max(64) }),
    produces: 'application/zip', response: z.any(),
  }),
};
