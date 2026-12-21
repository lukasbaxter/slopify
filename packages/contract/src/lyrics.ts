import { z } from 'zod';
import { route } from './route.ts';

export const LyricLine = z
  .object({
    startMs: z.number().int().nullable().describe('Null: the line has no time'),
    text: z.string(),
    parts: z
      .array(z.object({ startMs: z.number().int(), endMs: z.number().int(), text: z.string() }))
      .optional()
      .describe('The line in timed pieces (words, or single characters), for karaoke-style display. Joined, they are `text`.'),
  })
  .meta({ id: 'LyricLine' });

export const Lyrics = z
  .object({
    kind: z.enum(['synced', 'plain', 'instrumental']),
    source: z.string().describe('"file" (a .lrc beside the song), "tag", or the name of a lyrics provider'),
    lines: z.array(LyricLine),
  })
  .meta({ id: 'Lyrics' });

const TrackParams = z.object({ id: z.string() });

export const lyricsRoutes = {
  lyrics: route({
    id: 'getLyrics',
    method: 'GET',
    path: '/tracks/:id/lyrics',
    access: 'user',
    summary: "A song's lyrics. 404 when it has none.",
    params: TrackParams,
    response: Lyrics,
  }),
  refreshLyrics: route({
    id: 'refreshLyrics',
    method: 'POST',
    path: '/tracks/:id/lyrics/refresh',
    access: 'user',
    summary: 'Look for lyrics again now. A .lrc beside the song always wins.',
    params: TrackParams,
    response: Lyrics,
  }),
};
