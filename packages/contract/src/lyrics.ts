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

const Timed = { startMs: z.number().int(), endMs: z.number().int() };

export const TimedWord = z
  .object({
    ...Timed,
    text: z.string(),
    chars: z
      .array(z.object({ char: z.string(), ...Timed }).meta({ id: 'TimedChar' }))
      .optional()
      .describe('Every character of the word with its own time, when the source has that. Joined, they are `text`.'),
  })
  .meta({ id: 'TimedWord' });

export const TimedLine = z
  .object({
    ...Timed,
    text: z.string(),
    words: z.array(TimedWord).describe('The words of `text` in order, without the spaces between them. Empty: only the line itself is timed.'),
    voice: z
      .enum(['backing'])
      .optional()
      .describe('"backing": sung by a backing voice (an echo, an answer), not the lead. Such a line may sound while a lead line does; show it with the lead line it starts in, set apart from it. Left out: the lead.'),
    harmony: z.boolean().optional().describe('A backing voice sings these same words along with the lead'),
  })
  .meta({ id: 'TimedLine' });

export const LyricsTiming = z
  .object({
    verified: z.boolean().describe('The source checked this timing against the recording itself'),
    source: z.string().describe('Who made the timing'),
    lines: z.array(TimedLine),
  })
  .meta({ id: 'LyricsTiming' });

export const Lyrics = z
  .object({
    kind: z.enum(['synced', 'plain', 'instrumental']),
    source: z.string().describe('"file" (a .lrc beside the song), "tag", or the name of a lyrics provider'),
    lines: z.array(LyricLine),
    timing: LyricsTiming.optional().describe(
      'The same words timed below the line, for a line that fills in as it is sung. When present, show its lines in place of `lines`.',
    ),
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
