// Pictures are kept as files named by the SHA-256 of their bytes. The same
// cover found in a hundred songs is stored once, and a picture's address
// never changes, so clients can cache it forever.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../core/db.ts';

const KINDS: { mime: string; ext: string; magic: number[] }[] = [
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/webp', ext: 'webp', magic: [0x52, 0x49, 0x46, 0x46] },
  { mime: 'image/gif', ext: 'gif', magic: [0x47, 0x49, 0x46, 0x38] },
];

/** Works out what kind of picture the bytes are from how they start. */
function kindOf(bytes: Uint8Array) {
  return KINDS.find((k) => k.magic.every((b, i) => bytes[i] === b)) ?? null;
}

export class Artwork {
  private readonly db: Db;
  private readonly dir: string;

  constructor(db: Db, dataDir: string) {
    this.db = db;
    this.dir = path.join(dataDir, 'artwork');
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
}
