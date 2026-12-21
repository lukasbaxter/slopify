// Home's rows of mixes, and browsing by genre.
import { z } from 'zod';
import { AlbumSummary, Track } from './library.ts';
import { route } from './route.ts';

/** Minutes behind UTC, as JavaScript's `new Date().getTimezoneOffset()` gives it: a mix lasts the listener's own day. */
const tzOffset = z.coerce.number().int().min(-900).max(900).default(0);

export const Mix = z
  .object({
    id: z.string().describe("'daily:<artist id>', 'genre:<name>', 'decade:<year>', 'season:<name>' or 'artist:<artist id>'"),
    kind: z.enum(['daily', 'genre', 'decade', 'season', 'artist']),
    title: z.string(),
    description: z.string(),
    art: z.string().nullable().describe('Picture id for GET /art/{id}, or null'),
    artists: z.array(z.string()).describe('The first three artists in it'),
    count: z.number().int(),
    day: z.string().describe('The date it was put together for, YYYY-MM-DD'),
  })
  .meta({ id: 'Mix' });

export const mixRoutes = {
  stations: route({
    id: 'listDailyMixes', method: 'GET', path: '/home/stations', access: 'user',
    summary: 'A Daily Mix around each of the artists you play most: a hundred songs, the same all day. Empty for an account that has played nothing.',
    query: z.object({ tzOffset }),
    response: z.array(Mix),
  }),
  topMixes: route({
    id: 'listTopMixes', method: 'GET', path: '/home/mixes', access: 'user',
    summary: 'A mix for each of the genres you play most',
    query: z.object({ tzOffset }),
    response: z.array(Mix),
  }),
  made: route({
    id: 'listMadeForYou', method: 'GET', path: '/made', access: 'user',
    summary: 'Made for you: what is in season, "This Is" your top artists, a mix for every genre and decade the library has enough of',
    query: z.object({ tzOffset }),
    response: z.array(Mix),
  }),
  mix: route({
    id: 'getMix', method: 'GET', path: '/mixes/:id', access: 'user',
    summary: 'One mix with its songs',
    params: z.object({ id: z.string().max(100) }),
    query: z.object({ tzOffset }),
    response: Mix.extend({ tracks: z.array(Track) }),
  }),
  genres: route({
    id: 'listGenres', method: 'GET', path: '/genres', access: 'user',
    summary: 'The broad genres the library has albums of. Every album has exactly one, worked out from its songs\' tags.',
    response: z.array(z.object({ name: z.string(), albums: z.number().int(), tracks: z.number().int(), art: z.string().nullable() })),
  }),
  genreAlbums: route({
    id: 'listGenreAlbums', method: 'GET', path: '/genres/:name/albums', access: 'user',
    summary: 'The albums of a genre, newest first',
    params: z.object({ name: z.string().max(40) }),
    query: z.object({ offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100) }),
    response: z.object({ items: z.array(AlbumSummary), total: z.number().int() }),
  }),
};
