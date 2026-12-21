// Reading the files a listening history comes in: lines of JSON, a zip of
// such files (ListenBrainz's export), or one large JSON document (Koito's).
// All are read as streams from a file on disk; none is ever held whole.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';

/** No single record may be larger than this. */
const MAX_RECORD = 2 * 1024 * 1024;
/** A zip may unpack to at most this much. */
const MAX_INFLATED = 2 * 1024 ** 3;

/** The lines of a stream of bytes, one at a time. */
export async function* lines(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  for await (const chunk of chunks) {
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop() ?? '';
    if (rest.length > MAX_RECORD) throw new Error('A record is too large');
    for (const part of parts) {
      if (part.length > MAX_RECORD) throw new Error('A record is too large');
      yield part.replace(/\r$/, '');
    }
  }
  rest += decoder.end();
  if (rest.trim()) yield rest;
}

/**
 * The objects in the top-level "listens" array of a JSON document, one at a
 * time, without reading the document whole.
 */
export async function* koitoListens(chunks: AsyncIterable<Buffer>): AsyncGenerator<unknown> {
  const decoder = new StringDecoder('utf8');
  let depth = 0;
  let inString = false;
  let escaped = false;
  /** The text of the string being read at depth 1 (a key of the document). */
  let key = '';
  let lastKey = '';
  let inListens = false;
  let record: string[] | null = null;
  let size = 0;
  for await (const chunk of chunks) {
    const text = decoder.write(chunk);
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') {
          inString = false;
          if (depth === 1 && !record) lastKey = key;
        } else if (depth === 1 && !record && key.length < 64) key += c;
        continue;
      }
      if (c === '"') {
        inString = true;
        key = '';
      } else if (c === '{' || c === '[') {
        if (depth === 1 && c === '[' && lastKey === 'listens') inListens = true;
        else if (depth === 2 && inListens && c === '{') {
          record = [];
          size = 0;
          from = i;
        }
        depth++;
      } else if (c === '}' || c === ']') {
        depth--;
        if (record && depth === 2) {
          record.push(text.slice(from, i + 1));
          yield JSON.parse(record.join(''));
          record = null;
        } else if (depth === 1 && c === ']') {
          inListens = false;
          lastKey = '';
        }
      }
    }
    if (record) {
      record.push(text.slice(from));
      size += text.length - from;
      if (size > MAX_RECORD) throw new Error('A record is too large');
    }
  }
}

/**
 * The files in a zip on disk whose names fit, each as a stream of its
 * unpacked bytes. Reads the zip's directory at its end; plain zip only
 * (stored or deflated, under 4 GB).
 */
export async function* zipEntries(file: string, wanted: (name: string) => boolean): AsyncGenerator<{ name: string; data: AsyncIterable<Buffer> }> {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const tailLength = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, size - tailLength);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0) throw new Error('Not a zip file');
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryAt = tail.readUInt32LE(end + 16);
    if (directoryAt + directorySize > size || directorySize > 64 * 1024 * 1024) throw new Error('Not a zip file this server can read');
    const directory = Buffer.alloc(directorySize);
    await handle.read(directory, 0, directorySize, directoryAt);
    let inflated = 0;
    for (let i = 0, at = 0; i < count && at + 46 <= directory.length; i++) {
      if (directory.readUInt32LE(at) !== 0x02014b50) throw new Error('The zip file is damaged');
      const method = directory.readUInt16LE(at + 10);
      const packed = directory.readUInt32LE(at + 20);
      const nameLength = directory.readUInt16LE(at + 28);
      const local = directory.readUInt32LE(at + 42);
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength);
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
      if (!wanted(name) || !packed) continue;
      if (method !== 0 && method !== 8) throw new Error(`The zip file packs "${name}" in a way this server cannot read`);
      const header = Buffer.alloc(30);
      await handle.read(header, 0, 30, local);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('The zip file is damaged');
      const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const raw = fs.createReadStream(file, { start, end: start + packed - 1 });
      const stream = method === 8 ? raw.pipe(zlib.createInflateRaw()) : raw;
      yield {
        name,
        data: (async function* () {
          for await (const chunk of stream) {
            inflated += (chunk as Buffer).length;
            if (inflated > MAX_INFLATED) throw new Error('The zip file unpacks to more than 2 GB');
            yield chunk as Buffer;
          }
        })(),
      };
    }
  } finally {
    await handle.close();
  }
}

/** What kind of history file this is, from how it starts. */
export async function sniff(file: string): Promise<'zip' | 'koito' | 'lines'> {
  const handle = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (head[0] === 0x50 && head[1] === 0x4b) return 'zip';
    const text = head.toString('utf8', 0, bytesRead);
    // One document with a "listens" list, against one listen per line.
    return /^\s*\{[^\n]{0,400}"listens"\s*:\s*\[/.test(text) || /^\s*\{\s*("version"|"exported_at"|"user"|\n)/.test(text) ? 'koito' : 'lines';
  } finally {
    await handle.close();
  }
}
