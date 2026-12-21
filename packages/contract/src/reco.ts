// What the server picks for a listener: radio stations, and the songs it
// must never pick (hidden songs).
import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { Track } from './library.ts';
import { route } from './route.ts';

const IdParams = z.object({ id: z.string() });

const seed = { kind: z.enum(['track', 'artist', 'album', 'playlist']), id: z.string().max(64) };
export const RadioSeed = z.object(seed).meta({ id: 'RadioSeed' });

export const recoRoutes = {
  hiddenTrackIds: route({
    id: 'getHiddenTrackIds',
    method: 'GET',
    path: '/hidden/tracks/ids',
    access: 'user',
    summary: 'Every song the listener has hidden, as id -> when. Hidden songs are never picked by autoplay, radio or mixes.',
    response: z.record(z.string(), Timestamp),
  }),
  hideTrack: route({
    id: 'hideTrack', changes: 'hidden', method: 'PUT', path: '/hidden/tracks/:id', access: 'user',
    summary: 'Hide a song: never pick it for me. Also takes it out of what the server had lined up to play.',
    params: IdParams, response: Ok,
  }),
  unhideTrack: route({ id: 'unhideTrack', changes: 'hidden', method: 'DELETE', path: '/hidden/tracks/:id', access: 'user', summary: 'Stop hiding a song', params: IdParams, response: Ok }),

  radio: route({
    id: 'getRadio',
    method: 'GET',
    path: '/radio/:kind/:id',
    access: 'user',
    summary:
      'A station around a song, an artist, an album or one of your playlists: fifty songs, the same for a day. ' +
      'To play it, start the session with source { kind: "radio", seed }.',
    // Not RadioSeed itself: the parts of an address cannot be a named schema in OpenAPI.
    params: z.object(seed),
    query: z.object({ fresh: z.enum(['0', '1']).default('0').describe('1: put it together anew now') }),
    response: z.object({ seed: RadioSeed, name: z.string(), tracks: z.array(Track) }),
  }),
};
