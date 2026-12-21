// The qualities a song can be streamed in, and the playlists that list them.
// Nothing here touches the disk or ffmpeg: it is all text and arithmetic.

/** AAC qualities, by name. */
export const PROFILES: Record<string, { bitrate: string }> = {
  'aac-320': { bitrate: '320k' },
  'aac-160': { bitrate: '160k' },
  'aac-96': { bitrate: '96k' },
};

// Lossless as a stream: ALAC in fragmented MP4, the one container Apple
// takes it in. It is one quality on its own, with no gain applied (that
// would not be lossless). The original FLAC with byte ranges is not an
// option on a phone: iOS probes a FLAC with 25-odd range requests before
// the first note (2.7 s to start on home Wi-Fi, 20-30 s on hotel Wi-Fi).
export const LOSSLESS = 'alac';
export const isLossless = (profile: string) => profile === LOSSLESS;
export const knownProfile = (p: unknown): p is string =>
  typeof p === 'string' && (Object.hasOwn(PROFILES, p) || isLossless(p));
export const segmentExtension = (profile: string) => (isLossless(profile) ? 'm4s' : 'ts');

/** Every song starts on the lowest quality, the one that is prepared ahead for everything coming up. */
export const START_PROFILE = 'aac-96';
/** Lowest first, with the bandwidth each declares. */
export const LADDER: [profile: string, bandwidth: number][] = [
  ['aac-96', 125_000],
  ['aac-160', 200_000],
  ['aac-320', 400_000],
];

/** Seconds per segment. */
export const SEGMENT_SECONDS = 4;

/**
 * A variant is a profile, optionally with a volume gain applied, e.g.
 * "aac-320g-5.2" is 320k turned down 5.2 dB. Each variant is its own folder
 * in the cache.
 */
export function parseVariant(v: string): { profile: string; gain: number } | null {
  if (isLossless(v)) return { profile: LOSSLESS, gain: 0 };
  const match = /^(aac-\d+)(?:g(-?\d{1,2}(?:\.\d)?))?$/.exec(v);
  if (!match || !PROFILES[match[1]!]) return null;
  const gain = match[2] === undefined ? 0 : Number(match[2]);
  if (!Number.isFinite(gain) || gain < -20 || gain > 12) return null;
  return { profile: match[1]!, gain };
}

export const variantName = (profile: string, gain: number | null | undefined) =>
  gain ? `${profile}g${gain.toFixed(1).replace(/\.0$/, '')}` : profile;

/**
 * The master playlist for one song: every quality up to `max`, lowest first.
 * iOS starts on the first one listed, so a song begins on 96k (a 4 s segment
 * is about 50 KB) and steps up as segments arrive faster than they play.
 * All are AAC cut at the same frame boundaries, so a switch mid-song is
 * seamless. `query` is appended to every address (it carries the ticket).
 */
export function masterPlaylist(max: string, gain: number | null | undefined, query: string): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS'];
  const q = query ? `${query}&abr=1` : 'abr=1';
  if (isLossless(max)) {
    // Its own one-step ladder: mixing it with the AAC steps would mix two
    // container formats, which players are not promised to switch between.
    lines.push('#EXT-X-STREAM-INF:BANDWIDTH=1500000,CODECS="alac"', `${LOSSLESS}/index.m3u8?${q}`);
    return `${lines.join('\n')}\n`;
  }
  const top = LADDER.findIndex(([p]) => p === max);
  for (const [profile, bandwidth] of LADDER.slice(0, (top < 0 ? LADDER.length - 1 : top) + 1)) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},CODECS="mp4a.40.2"`,
      `${variantName(profile, gain)}/index.m3u8?${q}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The playlist ffmpeg will end up writing, worked out before it has written
 * anything.
 *
 * Why: iOS treats a playlist that is still growing as a live broadcast and
 * starts near its end, so a phone began songs anywhere from 4 to 40 seconds
 * in. It is therefore never shown an unfinished playlist. ffmpeg's cuts are
 * predictable (audio frames of 1024 samples, cut at the first frame past
 * each multiple of 4 s; ALAC frames are 4096 samples), and the song's length
 * and sample rate are in the database, so every segment's length is known
 * in advance. A sliver under 150 ms at the end is folded into the segment
 * before it, so a length a few ms off never lists a segment that never comes.
 */
export function syntheticPlaylist(durationMs: number, sampleRate: number, profile = 'aac-320'): string | null {
  const duration = durationMs / 1000;
  const rate = sampleRate > 0 ? sampleRate : 44_100;
  if (!(duration > 0)) return null;
  const lossless = isLossless(profile);
  const frame = lossless ? 4096 : 1024;
  const ends: number[] = [];
  for (let k = 1; ; k++) {
    const end = Math.ceil((k * SEGMENT_SECONDS * rate) / frame) * (frame / rate);
    if (end >= duration) break;
    ends.push(end);
  }
  if (ends.length && duration - ends.at(-1)! < 0.15) ends.pop();
  ends.push(duration);
  const lines = [
    '#EXTM3U',
    `#EXT-X-VERSION:${lossless ? 7 : 3}`,
    `#EXT-X-TARGETDURATION:${Math.ceil(SEGMENT_SECONDS + 0.05)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ];
  if (lossless) lines.push('#EXT-X-MAP:URI="init.mp4"');
  let previous = 0;
  ends.forEach((end, i) => {
    lines.push(`#EXTINF:${(end - previous).toFixed(6)},`, `s${String(i).padStart(4, '0')}.${segmentExtension(profile)}`);
    previous = end;
  });
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

/** Adds a query string to every segment address in a playlist. */
export function withQuery(playlist: string, query: string): string {
  if (!query) return playlist;
  return playlist
    .replace(/^(s\d+\.(?:ts|m4s))$/gm, `$1?${query}`)
    .replace(/^#EXT-X-MAP:URI="init\.mp4"$/m, `#EXT-X-MAP:URI="init.mp4?${query}"`);
}

export const countSegments = (playlist: string) => (playlist.match(/^s\d+\.(?:ts|m4s)\s*$/gm) ?? []).length;
