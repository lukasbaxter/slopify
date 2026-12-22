// What the server picks for a listener: radio stations, songs like a song,
// songs that fit words, and the songs it must never pick (hidden songs).
import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { Track } from './library.ts';
import { route } from './route.ts';

const IdParams = z.object({ id: z.string() });

const seed = { kind: z.enum(['track', 'artist', 'album', 'playlist']), id: z.string().max(64) };
export const RadioSeed = z.object(seed).meta({ id: 'RadioSeed' });
const PickedBy = z.string().nullable().describe("The id of the plugin that picked them; null: the server's own rules");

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

  similarTracks: route({
    id: 'getSimilarTracks',
    method: 'GET',
    path: '/tracks/:id/similar',
    access: 'user',
    summary:
      'Songs that go with a song: "more like this". Picked by a plugin that can (one that knows how the songs sound), ' +
      "else by the server's own rules: the same artists, artists that go with them, the same genres.",
    params: IdParams,
    query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }),
    response: z.object({ tracks: z.array(Track), by: PickedBy }),
  }),
  describedTracks: route({
    id: 'getDescribedTracks',
    method: 'GET',
    path: '/described',
    access: 'user',
    summary:
      'Songs that fit a description in words ("rainy sunday morning, soft guitar"), best first. Only a plugin can tell: ' +
      '`available` is false when none that can is switched on, and the list is then empty. Empty with `available` true: it did not answer.',
    query: z.object({ q: z.string().trim().min(1).max(500), limit: z.coerce.number().int().min(1).max(200).default(50) }),
    response: z.object({ available: z.boolean(), tracks: z.array(Track), by: PickedBy }),
  }),
};
