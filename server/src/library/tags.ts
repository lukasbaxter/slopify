// Reads what a music file says about itself.
import path from 'node:path';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { parseFile } from 'music-metadata';

export interface FileTags {
  title: string;
  /** Everyone credited on the track, in order. Never empty. */
  artists: string[];
  albumArtist: string;
  album: string;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  genres: string[];
  /** Who wrote it, when the file says. */
  composers: string[];
  durationMs: number;
  codec: string | null;
  bitrate: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
  channels: number | null;
  /** MusicBrainz recording id, when the file was tagged with one. */
  mbid: string | null;
  /** MusicBrainz release id (which edition of the album this file is from), when tagged. */
  releaseMbid: string | null;
  /** The picture stored inside the file, if any. */
  picture: Uint8Array | null;
}

export type TagReader = (file: string) => Promise<FileTags>;

// Bands whose names contain a separator and must not be split.
const KEEP_WHOLE = new Set([
  'ac/dc', 'sam & dave', 'tyler, the creator', 'earth, wind & fire',
  'simon & garfunkel', 'hall & oates', 'x ambassadors',
]);

/**
 * Splits a credit into its artists: the tag's own list when it has one,
 * otherwise "A; B", "A / B", "A, B", "A feat. B", "A vs B" and "A x B".
 */
export function splitArtists(list: string[] | undefined, single: string | undefined): string[] {
  const source = list?.length ? list : single ? [single] : [];
  const out: string[] = [];
  for (const raw of source) {
    const credit = raw.trim();
    if (!credit) continue;
    if (KEEP_WHOLE.has(credit.toLowerCase())) {
      if (!out.includes(credit)) out.push(credit);
      continue;
    }
    for (const chunk of credit.split(/\s*(?:;|\/|,|\b(?:feat|ft|featuring|vs)\.?\s+)\s*/i)) {
      // " x " only splits before a capital: "KAYTRANADA x Anderson .Paak" is
      // two artists, "salem x bones" is one name.
      for (const part of chunk.split(/\s+[xX]\s+(?=[A-Z])/)) {
        const name = part.trim();
        if (name && !out.includes(name)) out.push(name);
      }
    }
  }
  return out.length ? out : ['Unknown Artist'];
}

/**
 * The guests a title names: "Finesse (Remix) Feat. Cardi B", "Song (feat. A, B & C)",
 * "Song [ft. A]". Many files credit only the main artist and leave the guests in
 * the title. "with" is not read this way: "(With Strings)" is not a person.
 */
export function featuredIn(title: string): string[] {
  const found = /[(\[]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/i.exec(title) ?? /\s(?:feat\.?|ft\.?|featuring)\s+(.+)$/i.exec(title);
  if (!found) return [];
  // Names that hold a comma or an "&" are set aside while the list is split.
  const kept: string[] = [];
  let list = found[1]!;
  for (const name of KEEP_WHOLE) {
    const at = list.toLowerCase().indexOf(name);
    if (at >= 0) {
      kept.push(list.slice(at, at + name.length));
      list = `${list.slice(0, at)}\u0000${kept.length - 1}\u0000${list.slice(at + name.length)}`;
    }
  }
  return list
    .split(/\s*,\s*|\s+(?:&|and)\s+/i)
    .map((s) => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!).trim())
    .filter(Boolean);
}

const whole = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null);

/**
 * A file's length as ffprobe measures it. For the few files whose own
 * headers give a wrong length (seen on real libraries: MP3s that claim to
 * be a fraction of a second long).
 */
function probedSeconds(file: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
      { timeout: 30_000 },
      (err, stdout) => {
        const seconds = Number(String(stdout).trim());
        resolve(!err && Number.isFinite(seconds) && seconds > 0 ? seconds : null);
      },
    );
  });
}

export const readTags: TagReader = async (file) => {
  const meta = await parseFile(file, { duration: true, skipCovers: false });
  const c = meta.common;
  const f = meta.format;
  // Under a second, in a file too big for that: do not believe it.
  let seconds = f.duration ?? 0;
  if (seconds < 1 && (await fs.stat(file)).size > 64 * 1024) seconds = (await probedSeconds(file)) ?? seconds;
  const title = (c.title || path.basename(file, path.extname(file))).trim();
  const artists = splitArtists(c.artists, c.artist);
  return {
    // A file with no tags is named after itself and filed under its folder.
    title,
    artists,
    albumArtist: (c.albumArtist || artists[0]!).trim(),
    album: (c.album || path.basename(path.dirname(file))).trim(),
    trackNo: whole(c.trackNumber),
    discNo: whole(c.discNumber),
    year: whole(c.year),
    genres: [...new Set((c.genres ?? []).map((g) => g.trim()).filter(Boolean))],
    composers: [...new Set((c.composers ?? []).flatMap((n) => n.split(/\s*;\s*/)).map((n) => n.trim()).filter(Boolean))],
    durationMs: Math.round(seconds * 1000),
    codec: f.codec ?? null,
    bitrate: whole(f.bitrate),
    sampleRate: whole(f.sampleRate),
    bitDepth: whole(f.bitsPerSample),
    channels: whole(f.numberOfChannels),
    mbid: c.mbRecordingId ?? null,
    releaseMbid: c.mbReleaseId ?? null,
    picture: c.picture?.[0]?.data ?? null,
  };
};
