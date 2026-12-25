// Which of the files that peers offer are the album: every track of it,
// from one peer, in one format.
import type { Album, Track } from './lidarr.ts';
import type { PeerAnswer, PeerFile } from './slskd.ts';

export const FORMATS = [
  { value: 'flac', label: 'FLAC' },
  { value: 'mp3-320', label: 'MP3, 320 kbit/s' },
  { value: 'mp3', label: 'MP3, 190 kbit/s and up' },
  { value: 'aac', label: 'AAC (.m4a)' },
];

const isFormat: Record<string, (f: PeerFile) => boolean> = {
  flac: (f) => /\.flac$/i.test(f.filename),
  'mp3-320': (f) => /\.mp3$/i.test(f.filename) && (f.bitRate ?? 0) >= 315,
  mp3: (f) => /\.mp3$/i.test(f.filename) && (f.bitRate ?? 0) >= 190,
  aac: (f) => /\.m4a$/i.test(f.filename),
};

export const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
const parts = (file: string) => file.split(/[\\/]/);
const folderOf = (file: string) => parts(file).slice(0, -1).join('\\');

/** Other takes on a song, unless the album itself is one. */
const ODD = /\b(karaoke|instrumentals?|sped[ -]?up|slowed|nightcore|8d audio)\b/i;

/** How well a file's name and length fit a track. 0: not it. */
function fits(file: PeerFile, track: Track): number {
  const seconds = track.duration / 1000;
  const off = file.length && seconds ? Math.abs(file.length - seconds) : null;
  if (off !== null && off > 15) return 0;
  const name = parts(file.filename).at(-1)!.replace(/\.[^.]+$/, '');
  const number = Number(/^\D{0,3}(?:\d{1,2}[-.])?(\d{1,3})\b/.exec(name)?.[1] ?? NaN);
  const numbered = number === Number(track.trackNumber) || number === track.absoluteTrackNumber;
  const title = fold(track.title);
  const has = fold(name);
  const named = title !== '' && (has.endsWith(title) || (title.length >= 4 && has.includes(title)));
  if (named) return 2 + (numbered ? 1 : 0) + (has.endsWith(title) ? 1 : 0);
  return numbered && off !== null && off <= 3 ? 1 : 0;
}

/** A file for every track, or null. Best fits are given out first. */
function cover(files: PeerFile[], tracks: Track[]): { file: PeerFile; disc: number }[] | null {
  const pairs = tracks.flatMap((track, t) => files.map((file) => ({ t, track, file, score: fits(file, track) }))).filter((p) => p.score > 0).sort((a, b) => b.score - a.score);
  const byTrack = new Map<number, { file: PeerFile; disc: number }>();
  const used = new Set<PeerFile>();
  for (const p of pairs) {
    if (byTrack.has(p.t) || used.has(p.file)) continue;
    byTrack.set(p.t, { file: p.file, disc: p.track.mediumNumber });
    used.add(p.file);
  }
  return byTrack.size === tracks.length ? [...byTrack.values()] : null;
}

export interface Offer { username: string; format: string; files: { file: PeerFile; disc: number }[] }

/** What to download, best first: by the admin's order of formats, then peers that can send now, short queues, fast lines. */
export function offers(answers: PeerAnswer[], album: Pick<Album, 'title'>, tracks: Track[], formats: string[], not: string[] = []): Offer[] {
  if (!tracks.length) return [];
  const discs = new Set(tracks.map((t) => t.mediumNumber)).size;
  const peers = answers.filter((a) => !not.includes(a.username))
    .sort((a, b) => Number(b.hasFreeUploadSlot) - Number(a.hasFreeUploadSlot) || a.queueLength - b.queueLength || b.uploadSpeed - a.uploadSpeed);
  const out: Offer[] = [];
  for (const format of formats) {
    for (const peer of peers) {
      const folders = new Map<string, PeerFile[]>();
      for (const f of peer.files ?? []) {
        if (f.isLocked || !isFormat[format]?.(f)) continue;
        const folder = folderOf(f.filename);
        if (ODD.test(f.filename) && !ODD.test(album.title)) continue;
        // An album on several discs may be in a folder for each: then the folder above holds it all.
        for (const at of discs > 1 ? [folder, folderOf(folder)] : [folder]) folders.set(at, [...(folders.get(at) ?? []), f]);
      }
      for (const files of folders.values()) {
        const found = cover(files, tracks);
        if (!found) continue;
        out.push({ username: peer.username, format, files: found });
        break;
      }
    }
  }
  return out;
}

/** What to search Soulseek for: letters and digits, which is all it goes by. */
export function searchWords(artist: string, title: string): string {
  const words = (s: string) => s.replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return (/^various artists$/i.test(artist) ? words(title) : `${words(artist)} ${words(title)}`).trim();
}
