// Sending a file with byte ranges. Speakers seek in originals, and a phone
// resumes a whole-song download where a dead zone cut it off.
import fs from 'node:fs';
import type { FastifyReply } from 'fastify';

export const AUDIO_MIME: Record<string, string> = {
  '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff', '.wma': 'audio/x-ms-wma', '.ape': 'audio/x-ape', '.wv': 'audio/x-wavpack',
};

// An open-ended range (bytes=N-) is answered in pieces of this size when the
// player asks for it (?chunk=1). Over HTTP/2 every answer shares one receive
// window, and bytes a media element has not read yet hold it: two songs
// loading could make every other request wait for seconds. A 206 shorter
// than asked is valid; the element asks for the next piece when it wants it.
export const RANGE_CHUNK = 2 * 1024 * 1024;

/** ?chunk=1 means the default piece size; any other number is a size in bytes, within limits. */
export function chunkSize(query: unknown): number {
  const n = Number((query as { chunk?: unknown } | null)?.chunk) || 0;
  if (n <= 0) return 0;
  return n === 1 ? RANGE_CHUNK : Math.min(8 * 1024 * 1024, Math.max(16 * 1024, n));
}

/** `range` is the request's Range header, or undefined to send the whole file. */
export function sendRanged(
  range: string | undefined,
  reply: FastifyReply,
  file: { path: string; size: number; type: string },
  options: { cache?: string; chunk?: number } = {},
) {
  const { size } = file;
  reply
    .header('accept-ranges', 'bytes')
    .header('cache-control', options.cache ?? 'private, max-age=3600')
    .type(file.type);
  const match = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
  if (!match) {
    reply.header('content-length', size);
    return reply.send(fs.createReadStream(file.path));
  }
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  // bytes=-N means the last N bytes; longer than the file means all of it.
  if (!match[1] && match[2]) {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  }
  // BluOS asks for bytes=N-SIZE (one past the end) when it seeks. The rule
  // (RFC 9110) is to clamp; answering 416 broke every seek on those speakers.
  end = Math.min(end, size - 1);
  if (options.chunk && match[1] && !match[2]) end = Math.min(end, start + options.chunk - 1);
  if (start >= size || start > end) {
    return reply.code(416).header('content-range', `bytes */${size}`).send();
  }
  reply
    .code(206)
    .header('content-range', `bytes ${start}-${end}/${size}`)
    .header('content-length', end - start + 1);
  return reply.send(fs.createReadStream(file.path, { start, end }));
}
