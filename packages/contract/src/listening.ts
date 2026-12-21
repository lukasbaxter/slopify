import { z } from 'zod';
import { Timestamp } from './common.ts';
import { AlbumSummary, ArtistSummary, Track } from './library.ts';
import { route } from './route.ts';
import { PlaylistSummary } from './userdata.ts';

/** Minutes behind UTC, as JavaScript's `new Date().getTimezoneOffset()` gives it. Days and years are the listener's own. */
const TzOffset = z.coerce.number().int().min(-900).max(900).default(0);

const Totals = z.object({
  streams: z.number().int(),
  minutes: z.number().int(),
  daysStreamed: z.number().int(),
  uniqueTracks: z.number().int(),
  uniqueArtists: z.number().int(),
  uniqueAlbums: z.number().int(),
});

const Counted = { count: z.number().int(), seconds: z.number().int() };

export const ListeningStats = Totals.extend({
  total: z.number().int().describe('Every play the account has, whatever the range'),
  previous: Totals.nullable().describe('The same numbers for the range before this one. Null for "all".'),
  topTracks: z.array(z.object({ ...Counted, track: Track })),
  topArtists: z.array(z.object({ ...Counted, artist: ArtistSummary })),
  topAlbums: z.array(z.object({ ...Counted, album: AlbumSummary })),
  topGenres: z.array(z.object({ name: z.string(), count: z.number().int() })),
  perDay: z.array(z.object({ day: z.string().describe('YYYY-MM-DD'), count: z.number().int(), minutes: z.number().int() })),
  byHour: z.array(z.number().int()).length(24).describe('Plays in each hour of the day'),
  byHourSeconds: z.array(z.number().int()).length(24),
}).meta({ id: 'ListeningStats' });

export const HomeShortcut = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('album'), album: AlbumSummary }),
    z.object({ kind: z.literal('playlist'), playlist: PlaylistSummary }),
    z.object({ kind: z.literal('artist'), artist: ArtistSummary }),
  ])
  .meta({ id: 'HomeShortcut' });

/** One play, as a device reports it. */
export const PlayReport = z.object({
  trackId: z.string().max(64),
  id: z.guid().optional().describe('An id the device makes up for this play. A report sent again with the same id is counted once.'),
  listenedMs: z.number().int().min(0).optional().describe('How long they actually listened'),
  at: Timestamp.optional().describe('When, for plays made offline and sent later'),
  client: z.string().max(80).optional(),
  from: z
    .object({ kind: z.enum(['album', 'playlist', 'artist']), id: z.string().max(64) })
    .optional()
    .describe('What the listener started playing. Counts for Home only if the song really belongs to it.'),
  picked: z.boolean().default(false).describe('The listener chose this one song by itself (from search, say): that counts as its album'),
}).meta({ id: 'PlayReport' });

export const listeningRoutes = {
  recordPlay: route({
    id: 'recordPlay', changes: 'plays',
    method: 'POST',
    path: '/plays',
    access: 'user',
    summary: 'Report that a song was played. The same song again within a minute is the same play.',
    body: PlayReport,
    response: z.object({ recorded: z.boolean().describe('False when it was already known') }),
  }),
  home: route({
    id: 'getHome',
    method: 'GET',
    path: '/home',
    access: 'user',
    summary: 'The Home screen: what you last picked, what you play most, and what is new',
    response: z.object({
      recents: z.array(HomeShortcut).describe('The albums, playlists and artists last picked and played from, newest first'),
      topTracks: z.array(z.object({ plays: z.number().int(), track: Track })).describe('Most played in the last four weeks'),
      newestAlbums: z.array(AlbumSummary),
    }),
  }),
  topSongsYears: route({
    id: 'listTopSongsYears',
    method: 'GET',
    path: '/top-songs',
    access: 'user',
    summary: 'The years that have a "Your Top Songs" list, newest first',
    query: z.object({ tzOffset: TzOffset }),
    response: z.array(z.object({
      year: z.number().int(),
      songs: z.number().int().describe('Different songs played that year'),
      plays: z.number().int(),
      top: Track.nullable().describe('The most played song of the year'),
    })),
  }),
  topSongs: route({
    id: 'getTopSongs',
    method: 'GET',
    path: '/top-songs/:year',
    access: 'user',
    summary: 'The 100 most played songs of a year',
    params: z.object({ year: z.coerce.number().int().min(1970).max(9999) }),
    query: z.object({ tzOffset: TzOffset }),
    response: z.array(z.object({ plays: z.number().int(), track: Track })),
  }),
  history: route({
    id: 'listHistory',
    method: 'GET',
    path: '/history',
    access: 'user',
    summary: 'Plays, newest first. For the next page pass the `at` of the last one as `before`.',
    query: z.object({
      before: z.coerce.number().int().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
    response: z.array(z.object({ at: Timestamp, client: z.string().nullable(), track: Track })),
  }),
  historyStats: route({
    id: 'getListeningStats',
    method: 'GET',
    path: '/history/stats',
    access: 'user',
    summary: 'Listening statistics for a range: today, this week (from Monday), the last 4 weeks, 6 months, this year, or everything',
    query: z.object({ range: z.enum(['today', 'week', '4w', '6m', 'year', 'all']).default('4w'), tzOffset: TzOffset }),
    response: ListeningStats,
  }),
  prefs: route({
    id: 'getPrefs',
    method: 'GET',
    path: '/prefs',
    access: 'user',
    summary: "The account's settings, shared by its devices",
    response: z.record(z.string(), z.unknown()),
  }),
  setPrefs: route({
    id: 'setPrefs', changes: 'prefs',
    method: 'PATCH',
    path: '/prefs',
    access: 'user',
    summary: 'Change settings: the keys given are set, a key given as null is removed, the rest stay',
    body: z.record(z.string().max(100), z.unknown()),
    response: z.record(z.string(), z.unknown()),
  }),
};
