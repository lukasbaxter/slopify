import { z } from 'zod';
import { Timestamp } from './common.ts';
import { route } from './route.ts';

/** The id of a stored picture. Fetch it from /art/{id}. */
const ArtId = z.string().nullable().describe('Picture id for GET /art/{id}, or null');

export const ArtistRef = z.object({ id: z.string(), name: z.string() }).meta({ id: 'ArtistRef' });

export const AlbumRef = z.object({ id: z.string(), title: z.string() }).meta({ id: 'AlbumRef' });

export const AudioFormat = z
  .object({
    codec: z.string().nullable(),
    bitrate: z.number().int().nullable().describe('Bits per second'),
    sampleRate: z.number().int().nullable(),
    bitDepth: z.number().int().nullable(),
    channels: z.number().int().nullable(),
  })
  .meta({ id: 'AudioFormat' });

export const Track = z
  .object({
    id: z.string(),
    title: z.string(),
    artists: z.array(ArtistRef).describe('Everyone credited, in order'),
    album: AlbumRef,
    albumArtist: ArtistRef,
    trackNo: z.number().int().nullable(),
    discNo: z.number().int().nullable(),
    year: z.number().int().nullable(),
    durationMs: z.number().int(),
    genres: z.array(z.string()),
    art: ArtId,
    format: AudioFormat,
    addedAt: Timestamp,
    gain: z
      .object({
        track: z.number().nullable().describe('Levels this song against every other song'),
        album: z.number().nullable().describe('Levels its album as a whole, keeping the balance between its songs'),
      })
      .describe('Volume normalisation in dB, for players that scale the audio themselves. Null: not measured yet.'),
  })
  .meta({ id: 'Track' });
export type Track = z.infer<typeof Track>;

export const AlbumSummary = z
  .object({
    id: z.string(),
    title: z.string(),
    artist: ArtistRef,
    year: z.number().int().nullable(),
    art: ArtId,
    trackCount: z.number().int(),
    durationMs: z.number().int(),
    addedAt: Timestamp,
  })
  .meta({ id: 'AlbumSummary' });
export type AlbumSummary = z.infer<typeof AlbumSummary>;

export const Album = AlbumSummary.extend({
  genres: z.array(z.string()),
  tracks: z.array(Track).describe('In disc and track order'),
}).meta({ id: 'Album' });

export const ArtistSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    art: ArtId,
    albumCount: z.number().int(),
    trackCount: z.number().int(),
  })
  .meta({ id: 'ArtistSummary' });
export type ArtistSummary = z.infer<typeof ArtistSummary>;

export const Artist = ArtistSummary.extend({
  backdrop: ArtId.describe('A wide picture for the top of the page: an id for GET /art/{id}, or null'),
  albums: z.array(AlbumSummary).describe('Their own albums, newest first'),
  appearsOn: z.array(AlbumSummary).describe("Other artists' albums they are credited on"),
}).meta({ id: 'Artist' });

const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int() });

const Paging = {
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
};

export const ScanResult = z
  .object({
    startedAt: Timestamp,
    finishedAt: Timestamp.nullable(),
    files: z.number().int(),
    added: z.number().int(),
    changed: z.number().int(),
    moved: z.number().int(),
    removed: z.number().int(),
    note: z.string().nullable().describe('Why the scan failed, or why missing files were not marked'),
  })
  .meta({ id: 'ScanResult' });

export const ScanStatus = z
  .object({
    running: z.boolean(),
    filesSeen: z.number().int().describe('Files looked at so far by the running scan'),
    last: ScanResult.nullable().describe('The most recent scan, finished or not'),
  })
  .meta({ id: 'ScanStatus' });

export const libraryRoutes = {
  library: route({
    id: 'getLibrary',
    method: 'GET',
    path: '/library',
    access: 'user',
    summary: 'How big the library is, and a version that changes whenever it does',
    response: z.object({
      version: z.string(),
      artists: z.number().int(),
      albums: z.number().int(),
      tracks: z.number().int(),
      durationMs: z.number().int(),
    }),
  }),
  artists: route({
    id: 'listArtists',
    method: 'GET',
    path: '/artists',
    access: 'user',
    summary: 'Artists, A to Z',
    query: z.object(Paging),
    response: page(ArtistSummary),
  }),
  artist: route({
    id: 'getArtist',
    method: 'GET',
    path: '/artists/:id',
    access: 'user',
    summary: 'One artist with their albums',
    params: z.object({ id: z.string() }),
    response: Artist,
  }),
  artistTracks: route({
    id: 'listArtistTracks',
    method: 'GET',
    path: '/artists/:id/tracks',
    access: 'user',
    summary: 'Every track an artist is credited on',
    params: z.object({ id: z.string() }),
    query: z.object(Paging),
    response: page(Track),
  }),
  albums: route({
    id: 'listAlbums',
    method: 'GET',
    path: '/albums',
    access: 'user',
    summary: 'Albums',
    query: z.object({
      ...Paging,
      sort: z.enum(['title', 'artist', 'year', 'added']).default('title'),
    }),
    response: page(AlbumSummary),
  }),
  album: route({
    id: 'getAlbum',
    method: 'GET',
    path: '/albums/:id',
    access: 'user',
    summary: 'One album with its tracks',
    params: z.object({ id: z.string() }),
    response: Album,
  }),
  tracks: route({
    id: 'getTracks',
    method: 'GET',
    path: '/tracks',
    access: 'user',
    summary: 'Several tracks by id, in the order asked. Unknown ids are left out.',
    query: z.object({
      ids: z
        .string()
        .transform((s) => s.split(',').filter(Boolean))
        .pipe(z.array(z.string()).min(1).max(500))
        .describe('Comma-separated track ids'),
    }),
    response: z.array(Track),
  }),
  track: route({
    id: 'getTrack',
    method: 'GET',
    path: '/tracks/:id',
    access: 'user',
    summary: 'One track',
    params: z.object({ id: z.string() }),
    response: Track,
  }),
  search: route({
    id: 'search',
    method: 'GET',
    path: '/search',
    access: 'user',
    summary: 'Find tracks, albums and artists by words in their names',
    query: z.object({
      q: z.string().max(200),
      limit: z.coerce.number().int().min(1).max(100).default(20).describe('Per kind'),
    }),
    response: z.object({
      tracks: z.array(Track),
      albums: z.array(AlbumSummary),
      artists: z.array(ArtistSummary),
    }),
  }),
  art: route({
    id: 'getArt',
    method: 'GET',
    path: '/art/:id',
    // Public so <img> can load it without a token. The id is the SHA-256 of
    // the picture, so it cannot be guessed or used to list the library.
    access: 'public',
    summary: 'A picture: as stored, or with ?size= as a square JPEG of at least that many pixels (64, 160, 320, 640 or 1280)',
    params: z.object({ id: z.string() }),
    query: z.object({ size: z.coerce.number().int().min(1).max(4096).optional() }),
    produces: 'image/*',
    response: z.unknown(),
  }),

  startScan: route({
    id: 'startScan',
    method: 'POST',
    path: '/admin/scan',
    access: 'admin',
    summary: 'Scan the music folder now. Answers at once; the scan carries on.',
    body: z
      .object({ only: z.array(z.string()).max(100).optional().describe('Folders inside the music folder') })
      .nullish(),
    response: ScanStatus,
  }),
  scanStatus: route({
    id: 'getScanStatus',
    method: 'GET',
    path: '/admin/scan',
    access: 'admin',
    summary: 'Is a scan running, and how the last one went',
    response: ScanStatus,
  }),
};
