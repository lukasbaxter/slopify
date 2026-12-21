// What goes into the zip of an album or a playlist: the songs' files as
// they are, named so that they sort in order, in one folder.
import type { Track } from '@slopify/contract';
import type { Sources } from '../playback/sources.ts';
import type { ZipFile } from '../share/zip.ts';

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'audio';
export const attachment = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export const fileName = (t: { trackNo: number | null; discNo: number | null; title: string }, ext: string, withDisc: boolean) => {
  const number = t.trackNo === null ? '' : `${withDisc ? `${t.discNo ?? 1}-` : ''}${String(t.trackNo).padStart(2, '0')} `;
  return `${number}${safeName(t.title)}${ext}`;
};

/**
 * The files for a zip, and their size together. Songs whose file is gone
 * are left out. With `playlistFile`, an .m3u8 naming them in order is added,
 * which most players open as the playlist.
 */
export async function collectionFiles(
  sources: Sources,
  about: { kind: 'track' | 'album' | 'playlist'; title: string; tracks: Track[] },
  options: { playlistFile?: boolean } = {},
): Promise<{ files: ZipFile[]; total: number }> {
  const folder = safeName(about.title);
  const files: ZipFile[] = [];
  const names = new Set<string>();
  const listing = ['#EXTM3U'];
  let total = 0;
  const byDisc = about.kind === 'album' && new Set(about.tracks.map((t) => t.discNo ?? 1)).size > 1;
  for (const [i, track] of about.tracks.entries()) {
    const source = await sources.find(track.id);
    if (!source) continue;
    total += source.size;
    // In a playlist the songs are numbered by their place in it.
    const numbered = about.kind === 'playlist' ? { ...track, trackNo: i + 1, discNo: null } : track;
    let name = fileName(numbered, source.ext, byDisc);
    for (let n = 2; names.has(name.toLowerCase()); n++) name = fileName({ ...numbered, title: `${track.title} (${n})` }, source.ext, byDisc);
    names.add(name.toLowerCase());
    files.push({ name: `${folder}/${name}`, path: source.path });
    listing.push(`#EXTINF:${Math.round(track.durationMs / 1000)},${track.artists.map((a) => a.name).join(', ')} - ${track.title}`, name);
  }
  if (options.playlistFile && files.length) files.push({ name: `${folder}/${folder}.m3u8`, data: Buffer.from(`${listing.join('\n')}\n`) });
  return { files, total };
}
