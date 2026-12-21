// Moving a listening history in and out: ListenBrainz's files and Koito's.
import { z } from 'zod';
import { Timestamp } from './common.ts';
import { route } from './route.ts';

export const UnmatchedSong = z
  .object({
    key: z.string().describe('What the listens are matched by; give it back to match them'),
    title: z.string(),
    artist: z.string(),
    album: z.string().nullable(),
    listens: z.number().int(),
    lastAt: Timestamp,
  })
  .meta({ id: 'UnmatchedSong' });

const changes = 'history';

export const historyRoutes = {
  importHistory: route({
    id: 'importHistory', method: 'POST', path: '/history/import', access: 'user', changes,
    summary:
      'Bring in a listening history: a ListenBrainz export (the zip, or a .jsonl file of listens) or a Koito export (JSON). ' +
      'Send the file itself, with content type application/zip, application/x-ndjson, application/vnd.koito+json or ' +
      'application/octet-stream; what it is, is read from the file. Up to 1 GB. Listens of songs that are not in the ' +
      'library are kept aside and become plays when the song arrives. Importing the same file twice adds nothing.',
    consumes: 'file',
    response: z.object({
      records: z.number().int(),
      imported: z.number().int().describe('New listens, matched or not'),
      unmatched: z.number().int().describe('Of those, for songs not in the library'),
      duplicates: z.number().int(),
      invalid: z.number().int(),
    }),
  }),
  exportHistory: route({
    id: 'exportHistory', method: 'GET', path: '/history/export', access: 'user', ticket: true,
    summary: 'The whole listening history as a file, unmatched listens included',
    query: z.object({
      format: z.enum(['listenbrainz', 'listenbrainz-zip', 'koito']).default('listenbrainz').describe(
        'listenbrainz: one listen per line (.jsonl). listenbrainz-zip: as ListenBrainz exports, listens/YYYY/MM.jsonl. koito: Koito\'s JSON.',
      ),
    }),
    produces: 'application/octet-stream', response: z.any(),
  }),
  unmatched: route({
    id: 'listUnmatchedListens', method: 'GET', path: '/history/unmatched', access: 'user',
    summary: 'Songs in the imported history that are not in the library, most listened first',
    query: z.object({
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
    response: z.object({ items: z.array(UnmatchedSong), total: z.number().int(), listens: z.number().int() }),
  }),
  matchUnmatched: route({
    id: 'matchUnmatchedListens', method: 'POST', path: '/history/unmatched/match', access: 'user', changes,
    summary: 'Say which song in the library an unmatched song is: its listens become plays of it',
    body: z.object({ key: z.string().max(2000), trackId: z.string().max(64) }),
    response: z.object({ matched: z.number().int() }),
  }),
  matchUnmatchedCollection: route({
    id: 'matchUnmatchedCollection', method: 'POST', path: '/history/unmatched/match-collection', access: 'user', changes,
    summary:
      'Say which album or artist in the library an unmatched album or artist is. Its listens become plays where a ' +
      'title fits exactly one song there; the rest stay for matching one by one.',
    body: z.object({
      kind: z.enum(['album', 'artist']),
      targetId: z.string().max(64),
      sourceName: z.string().max(512).describe('The album or artist as the history names it'),
      sourceArtist: z.string().max(512).optional().describe('For an album: its artist in the history, to tell two albums of one name apart'),
    }),
    response: z.object({ matched: z.number().int(), remaining: z.number().int() }),
  }),
  resetHistory: route({
    id: 'resetHistory', method: 'DELETE', path: '/history', access: 'user', changes,
    summary: 'Delete the whole listening history of the account. Cannot be undone.',
    response: z.object({ plays: z.number().int(), unmatched: z.number().int() }),
  }),
};
