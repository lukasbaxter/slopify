// Sending what is played to a service that keeps a listening history:
// Last.fm, and ListenBrainz or anything that speaks its API (Koito, Maloja).
import { z } from 'zod';
import { route } from './route.ts';

export const Scrobbling = z
  .object({
    lastfm: z.object({
      available: z.boolean().describe('False: this server has no Last.fm API key set'),
      username: z.string().nullable().describe('The linked Last.fm account'),
    }),
    listenbrainz: z.object({
      available: z.boolean().describe('False: this server has no ListenBrainz address set'),
      connected: z.boolean(),
      username: z.string().nullable(),
    }),
    waiting: z.number().int().describe('Plays not sent yet'),
  })
  .meta({ id: 'Scrobbling' });

const changes = 'scrobbling';

export const scrobblingRoutes = {
  scrobbling: route({ id: 'getScrobbling', method: 'GET', path: '/scrobbling', access: 'user', summary: 'Which listening-history services this account sends to', response: Scrobbling }),
  lastfmStart: route({
    id: 'startLastfmLink', method: 'POST', path: '/scrobbling/lastfm/start', access: 'user',
    summary: 'Step one of linking Last.fm: the page to open, where the listener allows it',
    response: z.object({ url: z.string() }),
  }),
  lastfmFinish: route({
    id: 'finishLastfmLink', method: 'POST', path: '/scrobbling/lastfm/finish', access: 'user', changes,
    summary: 'Step two, after allowing it there. 409 when it was not allowed yet.',
    response: Scrobbling,
  }),
  lastfmUnlink: route({ id: 'unlinkLastfm', method: 'DELETE', path: '/scrobbling/lastfm', access: 'user', changes, summary: 'Stop sending to Last.fm', response: Scrobbling }),
  listenbrainzLink: route({
    id: 'linkListenbrainz', method: 'PUT', path: '/scrobbling/listenbrainz', access: 'user', changes,
    summary: "Send to ListenBrainz (or Koito, Maloja) with the account's user token from there. The token is checked first.",
    body: z.object({ token: z.string().trim().min(1).max(4096).regex(/^[^\r\n]+$/) }),
    response: Scrobbling,
  }),
  listenbrainzUnlink: route({ id: 'unlinkListenbrainz', method: 'DELETE', path: '/scrobbling/listenbrainz', access: 'user', changes, summary: 'Stop sending to ListenBrainz', response: Scrobbling }),
};
