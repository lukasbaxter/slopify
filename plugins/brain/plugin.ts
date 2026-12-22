// The brain: a recommender you run yourself (brain/ in this repository, a
// container of its own, on any machine). It listens to every song once to
// learn how it sounds, learns from how the household listens, and then
// picks what plays next, finds songs that sound like a song or like words
// you type, and can make the Daily Mixes by sound.
//
// The two talk both ways with one shared key:
//  - the brain service reads from Slopify: the catalogue, the plays, how
//    each listen went, likes and hidden songs, each song's audio, and the
//    rules set below (`host.serve`, under /api/v1/plugins/brain/serve/);
//  - Slopify asks the brain service for songs. When it is slow, down or
//    still learning, Slopify picks by its own rules as if it were not there.
import crypto from 'node:crypto';
import type { Asked, Host, Plugin, RecentListen, Served, SongsFound } from '../../server/src/plugins/api.ts';

/** What the brain service says about itself (GET /status). */
interface Status {
  phase?: string; paused?: string | null; songs?: number; heard?: number; undecodable?: number; left?: number; eta_s?: number | null;
  /** It is training, or has been asked to and has not started yet. */
  training?: boolean;
  last_train?: { trained_at?: number; skipped_at?: number; skipped?: string; metrics?: Record<string, number>; baselines?: { old_mix?: Record<string, number> } } | null;
  place?: string | null; place_error?: string | null; weather_now?: string | null; slopify_error?: string | null;
}

const hours = (s: number) => (s >= 5400 ? `about ${Math.round(s / 3600)} h` : `about ${Math.max(1, Math.round(s / 60))} min`);
const percent = (x: number) => `${(x * 100).toFixed(1)}%`;
const count = (n: number) => n.toLocaleString('en-US');

/** How the last training did: how often the song that really came next was in its first ten guesses. */
function trained(st: Status): string | null {
  const m = st.last_train?.metrics?.['hit@10'];
  const old = st.last_train?.baselines?.old_mix?.['hit@10'];
  return m !== undefined && old !== undefined ? `Next song in its top 10: ${percent(m)} (by artist and genre alone: ${percent(old)})` : null;
}

/** The brain's state in one line, for its task. */
export function statusLine(st: Status | null, error: string | null): string {
  if (error) return `Can't reach it: ${error}`;
  if (!st) return 'Connecting…';
  if (st.slopify_error) return `It can't reach this server: set SLOPIFY_URL on the brain service (${st.slopify_error})`;
  const parts: string[] = [];
  const heard = st.heard ?? 0;
  if ((st.left ?? 0) > 0) parts.push(`Heard ${count(heard)} of ${count(st.songs ?? 0)} songs${st.eta_s && !st.paused ? `, ${hours(st.eta_s)} to go` : ''}`);
  else parts.push(`Heard all ${count(heard)} songs`);
  if (st.paused) parts.push(st.paused.charAt(0).toUpperCase() + st.paused.slice(1));
  else if (st.phase === 'training') parts.push('Training');
  const how = trained(st);
  if (how) parts.push(how);
  else if (st.last_train?.skipped) parts.push(`Not picking what plays next yet: ${st.last_train.skipped}`);
  if (st.place_error) parts.push(`Location: ${st.place_error}`);
  else if (st.weather_now && st.place) parts.push(`${st.weather_now} in ${st.place}`);
  if (st.undecodable) parts.push(`${count(st.undecodable)} won't decode`);
  return parts.join(' · ');
}

/** "host:8097" or a full address, as the base to ask at; '' when nothing is filled in. */
export function serviceAddress(typed: string): string {
  const text = typed.trim().replace(/\/+$/, '');
  if (!text) return '';
  return /^https?:\/\//i.test(text) ? text : `http://${text}`;
}

const recentFor = (recent: RecentListen[]) => recent.map((r) => ({ id: r.song, at: r.at, ms: r.playedMs, reason: r.reason }));

/** What the brain service reads from Slopify. The field names are the ones it files things under. */
function served(host: Host): (asked: Asked) => Promise<Served | null> {
  const number = (text: string | undefined) => Number(text) || 0;
  return async ({ method, path, query }) => {
    if (method !== 'GET') return null;
    const lib = host.library;
    if (path === 'settings') {
      return {
        json: {
          settings: {
            enabled: host.setting<boolean>('next'), power: host.setting('power'), fromHour: host.setting<number>('fromHour'), toHour: host.setting<number>('toHour'),
            pauseListening: host.setting<boolean>('pauseListening'), location: host.setting('location'),
          },
          tz: lib.timeZone,
          listening: lib.listening(),
        },
      };
    }
    if (path === 'catalog') {
      return {
        json: {
          items: lib.songs(number(query.after), number(query.limit) || 5000).map((s) => ({
            seq: s.seq, id: s.id, title: s.title, artist: s.artists.map((a) => a.name).join(', '), artist_ids: s.artists.map((a) => a.id),
            album: s.album.title, album_id: s.album.id, genres: s.genres, year: s.year, duration_ms: s.durationMs, added_at: s.addedAt,
          })),
        },
      };
    }
    if (path === 'ids') return { json: { ids: lib.songIds() } };
    if (path === 'plays') {
      const after = query.song ? { at: number(query.at), listener: query.listener ?? '', song: query.song } : null;
      return {
        json: {
          items: lib.plays(after, number(query.limit) || 50_000).map((p) => ({ user_id: p.listener, track_id: p.song, at: p.at, client: p.client })),
          total: lib.playCount(),
        },
      };
    }
    if (path === 'events') {
      return {
        json: {
          items: lib.listens(number(query.after), number(query.limit) || 50_000).map((e) => ({
            seq: e.seq, user_id: e.listener, track_id: e.song, at: e.at, ms_played: e.playedMs, end_ms: e.endMs, duration_ms: e.durationMs,
            reason: e.reason, shuffle: e.shuffled ? 'on' : 'off', client: e.client,
          })),
        },
      };
    }
    if (path === 'taste') {
      const row = (t: { listener: string; song: string; at: number }) => ({ user_id: t.listener, track_id: t.song, at: t.at });
      return { json: { likes: lib.likes().map(row), dislikes: lib.hidden().map(row), users: lib.listeners() } };
    }
    if (path.startsWith('audio/')) {
      const file = await lib.audio(decodeURIComponent(path.slice('audio/'.length)));
      return file && { file };
    }
    return null;
  };
}

export default {
  id: 'brain',
  name: 'Brain',
  description:
    'A recommender you run yourself (the brain service, in a container of its own). It listens to every song once, learns from how the household listens, ' +
    'and then picks what plays next, finds songs that sound like a song or like words you type, and can make the Daily Mixes by sound. ' +
    'Talks only to that service. Without it, or while it is slow or still learning, Slopify picks by its own rules.',
  version: '1.0.0',
  settings: [
    { key: 'address', label: 'Brain service', help: 'Where the brain service listens: its machine and port. Empty: not asked.', type: 'text', default: '', placeholder: 'brain.example:8097', maxLength: 253 },
    { key: 'key', label: 'Key', help: 'The same long random key the brain service was started with (BRAIN_KEY). With it the service reads the library and the listening history from this server.', type: 'secret' },
    { key: 'next', label: 'Use it for what plays next', help: "Smart shuffle, autoplay when the queue ends, and stations. Off: Slopify's own picks; the brain keeps learning.", type: 'toggle', default: true },
    { key: 'mixes', label: 'Daily Mixes by sound', help: "Each Daily Mix is the artist plus the songs that sound most like the artist's songs you play most. Off: artists and genres that go with them.", type: 'toggle', default: false },
    {
      key: 'power', label: 'Power', help: 'For the heavy work: listening to new songs and retraining.', type: 'select', default: 'normal',
      options: [
        { value: 'full', label: 'Full: no breaks' },
        { value: 'normal', label: 'Normal: 10 min on, 10 off' },
        { value: 'light', label: 'Light: 5 min on, 15 off' },
        { value: 'cpu', label: "Don't use the graphics card (slow)" },
      ],
    },
    { key: 'fromHour', label: 'Heavy work from', type: 'number', min: 0, max: 23, unit: ':00', default: 0 },
    { key: 'toHour', label: 'Heavy work until', help: 'The same hour twice means any time. 1 and 7: only overnight.', type: 'number', min: 0, max: 23, unit: ':00', default: 0 },
    { key: 'pauseListening', label: 'Pause while anyone is listening', help: 'It reads each new song from your library once. Turn on if your disks are slow.', type: 'toggle', default: false },
    { key: 'location', label: 'Where you listen', help: 'A city, for the weather. Looked up once on Open-Meteo by the brain service. Empty: none.', type: 'text', default: '', placeholder: 'Lisbon, Portugal', maxLength: 100 },
  ],
  setup(host) {
    const base = serviceAddress(host.setting('address'));
    const key = host.setting('key');
    if (!key) return {};
    // The key opens the whole library and everyone's listening to whoever has it.
    if (key.length < 24) throw new Error('The key is too short. Use a long random one, for example from: openssl rand -hex 32');
    host.serve(key, served(host));
    if (!base) return {};

    /** Asks the brain service; null when it has no answer yet (still learning). */
    const post = async (path: string, body: unknown, timeoutMs: number): Promise<{ items?: unknown } | null> => {
      const res = await host.fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-brain-key': key }, body: JSON.stringify(body), timeoutMs });
      if (res.status === 503) return null;
      if (res.status === 401) throw new Error('the key is not the same on both sides');
      if (res.status !== 200) throw new Error(`the brain service answered ${res.status}`);
      return (await res.json()) as { items?: unknown };
    };
    const ids = (answer: { items?: unknown } | null): SongsFound | null => {
      if (!answer || !Array.isArray(answer.items)) return null;
      // /search answers with { id, sound } for each song, the others with ids.
      return answer.items.flatMap((x) => (typeof x === 'string' ? [x] : typeof (x as { id?: unknown })?.id === 'string' ? [(x as { id: string }).id] : []));
    };

    let status: Status | null = null;
    let error: string | null = null;
    const look = async () => {
      try {
        const res = await host.fetch(`${base}/status`, { headers: { 'x-brain-key': key }, timeoutMs: 5000 });
        if (res.status !== 200) throw new Error(res.status === 401 ? 'the key is not the same on both sides' : `it answered ${res.status}`);
        status = (await res.json()) as Status;
        error = null;
      } catch (err) {
        error = (err as Error).name === 'TimeoutError' ? 'no answer in time' : (err as Error).message;
      }
      return status;
    };
    host.every(60, async () => void (await look()));
    host.task({
      name: 'Brain',
      description:
        'The recommender in its own container: learns how everyone listens and how each song sounds. ' +
        'Its line says what it is doing; running the task retrains it now. Its rules are in the Brain plugin\'s settings.',
      daily: '04:00',
      info: () => statusLine(status, error),
      async run(step) {
        const done = (st: Status | null) => Math.max(st?.last_train?.trained_at ?? 0, st?.last_train?.skipped_at ?? 0);
        const before = done(await look());
        if (error) throw new Error(error);
        const ask = async () => {
          const res = await host.fetch(`${base}/train`, { method: 'POST', headers: { 'x-brain-key': key } });
          if (res.status !== 200) throw new Error(`The brain service answered ${res.status}`);
        };
        await ask();
        step('Training');
        // Minutes on a graphics card; on a processor alone, with years of listening, it can be hours.
        for (let i = 0; i < 3 * 720; i++) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          const st = await look();
          if (done(st) > before) return st?.last_train?.skipped ? `Not trained: ${st.last_train.skipped}` : (trained(st!) ?? 'Retrained');
          // Restarted meanwhile, it no longer knows it was asked: ask again.
          if (st && st.training === false) await ask().catch(() => undefined);
          step(st?.phase === 'training' ? 'Training' : 'Waiting for the brain to start');
        }
        throw new Error('The brain did not finish training in three hours');
      },
    });

    return {
      ...(host.setting<boolean>('next') && {
        nextSongs: async (w) => ids(await post('/recommend', {
          user: w.listener, mode: w.mode, seeds: w.seeds, n: w.count, exclude: w.exclude, client: w.device, recent: recentFor(w.recent), now: w.now,
        }, 2000)),
      }),
      similarSongs: async (w) => ids(await post('/similar', { user: w.listener, seeds: w.songs, n: w.count, exclude: w.exclude }, 4000)),
      // The first search after a while loads the audio model again: it gets longer.
      songsForWords: async (w) => ids(await post('/search', { user: w.listener, text: w.words, n: w.count, exclude: w.exclude, recent: recentFor(w.recent), now: w.now }, 30_000)),
      ...(host.setting<boolean>('mixes') && {
        artistMix: async (w) => ids(await post('/similar', {
          user: w.listener, seeds: w.songs, n: w.count, exclude: w.exclude, near: w.near,
          // The same draw all day: the mix does not change between two looks at it.
          seed: crypto.createHash('sha1').update(`${w.listener}|${w.artist.id}|${w.day}`).digest().readUInt32BE(0),
        }, 6000)),
      }),
    };
  },
  actions: [
    {
      id: 'check',
      label: 'Check the connection',
      help: 'Asks the brain service what it is doing.',
      async run(host) {
        const base = serviceAddress(host.setting('address'));
        if (!base || !host.setting('key')) throw new Error('Fill in the brain service and the key first.');
        const res = await host.fetch(`${base}/status`, { headers: { 'x-brain-key': host.setting('key') }, timeoutMs: 5000 });
        if (res.status === 401) throw new Error('It answers, but the key is not the same on both sides.');
        if (res.status !== 200) throw new Error(`It answered ${res.status}.`);
        return statusLine((await res.json()) as Status, null);
      },
    },
  ],
} satisfies Plugin;
