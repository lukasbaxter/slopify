// Pictures are kept as files named by the SHA-256 of their bytes. The same
// cover found in a hundred songs is stored once, and a picture's address
// never changes, so clients can cache it forever.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../core/db.ts';

const KINDS: { mime: string; ext: string; magic: number[] }[] = [
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/webp', ext: 'webp', magic: [0x52, 0x49, 0x46, 0x46] },
  { mime: 'image/gif', ext: 'gif', magic: [0x47, 0x49, 0x46, 0x38] },
];

/** Works out what kind of picture the bytes are from how they start. */
/** What kind of picture these bytes are (JPEG, PNG, WebP, GIF), or undefined when they are not one. */
export const imageKind = (bytes: Uint8Array) => kindOf(bytes);

function kindOf(bytes: Uint8Array) {
  const kind = KINDS.find((k) => k.magic.every((b, i) => bytes[i] === b)) ?? null;
  // "RIFF" also starts sound and video files; a WebP says so eight bytes in.
  if (kind?.ext === 'webp' && Buffer.from(bytes.subarray(8, 12)).toString('latin1') !== 'WEBP') return null;
  return kind;
}

/** The sizes pictures are served in, in pixels, square. A request gets the smallest that is large enough. */
export const SIZES = [64, 160, 320, 640, 1280];

/**
 * How a JPEG says it must be turned to be upright (EXIF orientation, 1-8),
 * or 1. Phones store photos sideways and say so here; a resized copy must
 * be turned for real, because the note is lost.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1]!;
    const length = b.readUInt16BE(at + 2);
    // APP1 holding "Exif": a small TIFF file with the tags in it.
    if (marker === 0xe1 && b.toString('latin1', at + 4, at + 10) === 'Exif\0\0') {
      const tiff = at + 10;
      const little = b.toString('latin1', tiff, tiff + 2) === 'II';
      const u16 = (o: number) => (little ? b.readUInt16LE(o) : b.readUInt16BE(o));
      const u32 = (o: number) => (little ? b.readUInt32LE(o) : b.readUInt32BE(o));
      try {
        const dir = tiff + u32(tiff + 4);
        for (let i = 0, n = u16(dir); i < n; i++) {
          const entry = dir + 2 + i * 12;
          if (u16(entry) === 0x0112) {
            const value = u16(entry + 8);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
      } catch {
        // Cut short or nonsense: as if it said nothing.
      }
      return 1;
    }
    // The picture itself starts: no more notes follow.
    if (marker === 0xda) break;
    at += 2 + length;
  }
  return 1;
}

/** The ffmpeg filters that put a picture upright, for each orientation. */
const UPRIGHT: Record<number, string> = {
  2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=0', 6: 'transpose=1', 7: 'transpose=3', 8: 'transpose=2',
};

export class Artwork {
  private readonly db: Db;
  private readonly dir: string;
  private readonly sizedDir: string;
  private readonly making = new Map<string, Promise<string | null>>();
  /** Pictures ffmpeg could not read (an animated WebP, say): not tried again until the server restarts. */
  private readonly unreadable = new Set<string>();
  private waiting: (() => void)[] = [];
  private running = 0;

  /** `cacheDir`: where resized copies go. They are made again when missing, so it can be emptied at any time. */
  constructor(db: Db, dataDir: string, cacheDir = path.join(dataDir, 'cache')) {
    this.db = db;
    this.dir = path.join(dataDir, 'artwork');
    this.sizedDir = path.join(cacheDir, 'art');
  }

  private fileFor(id: string, ext: string) {
    return path.join(this.dir, id.slice(0, 2), `${id}.${ext}`);
  }

  /** Stores a picture and returns its id, or null when the bytes are not a picture. */
  store(bytes: Uint8Array, now: number): string | null {
    const kind = kindOf(bytes);
    if (!kind) return null;
    const id = crypto.createHash('sha256').update(bytes).digest('hex');
    const file = this.fileFor(id, kind.ext);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Written beside its final name and renamed: a crash cannot leave half a picture.
      fs.writeFileSync(`${file}.part`, bytes);
      fs.renameSync(`${file}.part`, file);
    }
    this.db.run(
      'INSERT OR IGNORE INTO artwork (id, mime, bytes, created_at) VALUES (?, ?, ?, ?)',
      id, kind.mime, bytes.length, now,
    );
    return id;
  }

  /** Where a stored picture is, or null. */
  find(id: string): { file: string; mime: string } | null {
    if (!/^[0-9a-f]{64}$/.test(id)) return null;
    const row = this.db.get<{ mime: string }>('SELECT mime FROM artwork WHERE id = ?', id);
    const kind = KINDS.find((k) => k.mime === row?.mime);
    if (!kind) return null;
    const file = this.fileFor(id, kind.ext);
    return fs.existsSync(file) ? { file, mime: kind.mime } : null;
  }

  /**
   * A stored picture as a square JPEG of at least `wanted` pixels (the next
   * size up in SIZES), cut from the middle. Made the first time it is asked
   * for and kept. A picture that is smaller than that is sent as it is.
   */
  async sized(id: string, wanted: number): Promise<{ file: string; mime: string } | null> {
    const original = this.find(id);
    if (!original) return null;
    const size = SIZES.find((s) => s >= wanted) ?? SIZES[SIZES.length - 1]!;
    const file = path.join(this.sizedDir, id.slice(0, 2), `${id}-${size}.jpg`);
    if (fs.existsSync(file)) return { file, mime: 'image/jpeg' };
    if (this.unreadable.has(id)) return original;
    const key = `${id}-${size}`;
    let job = this.making.get(key);
    if (!job) {
      job = this.resize(original.file, file, size).finally(() => this.making.delete(key));
      this.making.set(key, job);
    }
    const made = await job;
    if (!made) this.unreadable.add(id);
    return made ? { file: made, mime: 'image/jpeg' } : original;
  }

  /** Resolves to the resized file, or null when the original should be sent instead. Three at a time. */
  private async resize(from: string, to: string, size: number): Promise<string | null> {
    while (this.running >= 3) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running++;
    try {
      const head = Buffer.alloc(128 * 1024);
      const handle = await fsp.open(from, 'r');
      const { bytesRead } = await handle.read(head, 0, head.length, 0).finally(() => handle.close());
      const turn = UPRIGHT[jpegOrientation(head.subarray(0, bytesRead))];
      await fsp.mkdir(path.dirname(to), { recursive: true });
      const part = `${to}.${process.pid}.part`;
      const filters = [
        ...(turn ? [turn] : []),
        // Never enlarged: a small picture stays the size it is.
        `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=increase:flags=lanczos`,
        `crop='min(min(iw,ih),${size})':'min(min(iw,ih),${size})'`,
      ];
      const ok = await new Promise<boolean>((resolve) => {
        execFile(
          'ffmpeg',
          ['-v', 'error', '-noautorotate', '-i', from, '-vf', filters.join(','), '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-update', '1', '-y', part],
          { timeout: 30_000 },
          (err) => resolve(!err),
        );
      });
      if (!ok) {
        await fsp.rm(part, { force: true });
        return null;
      }
      await fsp.rename(part, to);
      return to;
    } catch {
      return null;
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}
