// The tasks the server ships with. Each feature adds its own here.
import type { Config } from '../core/config.ts';
import path from 'node:path';
import { backupDatabase, listBackups } from '../core/backup.ts';
import type { Pictures } from '../library/pictures.ts';
import type { TrackCredits } from '../library/trackcredits.ts';
import { tidyArtistFolders } from '../library/folders.ts';
import type { Db } from '../core/db.ts';
import type { Scanner } from '../library/scanner.ts';
import type { History } from '../user/history.ts';
import type { Genres } from '../library/genres.ts';
import type { Lyrics } from '../lyrics/lyrics.ts';
import type { Loudness } from '../playback/loudness.ts';
import type { Transcoder } from '../playback/transcoder.ts';
import type { Scheduler } from './scheduler.ts';

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function addBuiltinTasks(scheduler: Scheduler, o: { config: Config; scanner: Scanner; transcoder: Transcoder; loudness: Loudness; lyrics: Lyrics; history: History; genres: Genres; db: Db; now: () => number; pictures: Pictures; trackCredits: TrackCredits; log: (message: string) => void }) {
  scheduler.add({
    id: 'scan',
    name: 'Scan library',
    description: 'Looks through the music folder for new, changed and removed files.',
    schedule: { mode: 'daily', at: '04:00' },
    watchDir: o.config.musicDir,
    async run(ctx) {
      const timer = setInterval(() => ctx.step(`${o.scanner.progress} files looked at`), 2000);
      try {
        const r = await o.scanner.scan();
        const parts = [`${r.files} files`, `${r.added} new`, `${r.changed} changed`, `${r.moved} moved`, `${r.removed} gone`];
        // Imported listens that were waiting for a song that has now arrived become plays.
        const matched = r.added || r.changed ? o.history.reconcile() : 0;
        if (matched) parts.push(`${matched} imported listens matched`);
        // Every album gets its broad genre again: tags may have changed.
        if (r.added || r.changed || r.removed) o.genres.settle();
        return r.note ? `${parts.join(', ')}. ${r.note}` : parts.join(', ');
      } finally {
        clearInterval(timer);
      }
    },
  });

  scheduler.add({
    id: 'cache',
    name: 'Tidy the cache',
    description: 'Counts what the transcode cache holds and removes the least recently used past its size limit.',
    schedule: { mode: 'daily', at: '03:30' },
    alongside: true,
    info: () => `${gb(o.transcoder.usage.bytes)} of ${gb(o.config.cacheMaxBytes)} used`,
    async run() {
      await o.transcoder.load();
      const { bytes, variants } = o.transcoder.usage;
      return `${variants} prepared streams, ${gb(bytes)} of ${gb(o.config.cacheMaxBytes)}`;
    },
  });

  scheduler.add({
    id: 'loudness',
    name: 'Measure loudness',
    description:
      'Measures every song once, so playback can even out the volume between songs. ' +
      'Songs about to play are measured on the spot; this goes through the rest. About a second per song.',
    schedule: { mode: 'interval', hours: 1 },
    alongside: true,
    settings: [{ key: 'workers', label: 'Songs at once', type: 'number', min: 1, max: 4, default: 2 }],
    info: () => {
      const left = o.loudness.pending().length;
      return left ? `${left.toLocaleString('en')} songs to measure` : 'Every song is measured';
    },
    async run(ctx) {
      const ids = o.loudness.pending();
      if (!ids.length) return 'Every song is measured';
      let done = 0;
      let failed = 0;
      let next = 0;
      const worker = async () => {
        while (next < ids.length) {
          if (await o.loudness.measure(ids[next++]!)) done++;
          else failed++;
          if ((done + failed) % 25 === 0) ctx.step(`${done + failed} of ${ids.length}`, (done + failed) / ids.length);
        }
      };
      await Promise.all(Array.from({ length: ctx.setting<number>('workers') }, worker));
      return `${done} measured${failed ? `, ${failed} could not be measured` : ''}`;
    },
  });

  scheduler.add({
    id: 'credits',
    name: 'Complete song credits',
    description:
      'Files often name only the main artist of a song. For songs that say which recording they are (a MusicBrainz id), ' +
      'this asks the plugins that are switched on who else is on it, and adds them. Nothing in the music folder is changed.',
    schedule: { mode: 'interval', hours: 6 },
    settings: [{ key: 'perRun', label: 'Songs per run', type: 'number', min: 100, max: 1000000, default: 50000 }],
    info: () => {
      const c = o.trackCredits.counts();
      const n = (x: number) => x.toLocaleString('en');
      return `${n(c.asked)} of ${n(c.known)} songs that name their recording have been looked up`;
    },
    async run(ctx) {
      if (!o.trackCredits.able) return 'No plugin that knows credits is switched on';
      const todo = o.trackCredits.pending(ctx.setting<number>('perRun'));
      let added = 0, looked = 0, unasked = 0;
      for (const [i, track] of todo.entries()) {
        const got = await o.trackCredits.settle(track);
        if (got === null) { if (++unasked >= 20 && looked === 0) break; } else { looked++; added += got; }
        if (i % 50 === 0) ctx.step(`${i} of ${todo.length}`, i / todo.length);
      }
      if (added) o.trackCredits.finish();
      return todo.length ? `Looked up ${looked} songs, added ${added} artists${unasked ? `; ${unasked} could not be asked` : ''}` : 'Nothing to look up';
    },
  });

  scheduler.add({
    id: 'pictures',
    name: 'Fetch pictures',
    description:
      'Looks for pictures the library lacks: album covers, artist portraits (artist.jpg in the artist\'s folder) and backdrops (backdrop.jpg). ' +
      'What is not in the music folder is asked of the plugins that are switched on. Not found: asked again weekly, later monthly.',
    schedule: { mode: 'interval', hours: 6 },
    settings: [
      { key: 'covers', label: 'Album covers', type: 'toggle', default: true },
      { key: 'artists', label: 'Artist pictures', type: 'toggle', default: true },
      { key: 'backdrops', label: 'Artist backdrops', type: 'toggle', default: true },
      { key: 'perRun', label: 'Lookups per run', type: 'number', min: 10, max: 100000, default: 500 },
    ],
    info: () => {
      const c = o.pictures.counts();
      const n = (x: number) => x.toLocaleString('en');
      return `${n(c.covers)} of ${n(c.albums)} albums have a cover; ${n(c.portraits)} of ${n(c.artists)} artists a picture, ${n(c.backdrops)} a backdrop`;
    },
    async run(ctx) {
      let left = ctx.setting<number>('perRun');
      const found = { album: 0, artist: 0, backdrop: 0 };
      let looked = 0;
      for (const [kind, key] of [['album', 'covers'], ['artist', 'artists'], ['backdrop', 'backdrops']] as const) {
        if (!ctx.setting<boolean>(key)) continue;
        const ids = o.pictures.pending(kind, left);
        for (const [i, id] of ids.entries()) {
          if ((await o.pictures.find(kind, id)) === 'found') found[kind]++;
          if (i % 10 === 0) ctx.step(`${kind === 'album' ? 'Album covers' : kind === 'artist' ? 'Artist pictures' : 'Backdrops'}: ${i} of ${ids.length}`, i / ids.length);
        }
        looked += ids.length;
        left -= ids.length;
        if (left <= 0) break;
      }
      return looked ? `Found ${found.album} covers, ${found.artist} artist pictures, ${found.backdrop} backdrops (looked for ${looked})` : 'Nothing to look for';
    },
  });

  scheduler.add({
    id: 'folders',
    name: 'Tidy artist folders',
    description:
      'One folder per artist: an album filed under a folder named after several people ("A & B/Album") is moved into its primary artist\'s folder ("A/Album"). ' +
      'Whole folders are moved, nothing is deleted or overwritten. Run it by hand; with "Move" off it only reports what it would do.',
    schedule: { mode: 'off' },
    settings: [{ key: 'move', label: 'Move the folders (off: only report)', type: 'toggle', default: false }],
    async run(ctx) {
      const move = ctx.setting<boolean>('move');
      if (move && !o.config.saveToLibrary) return 'The music folder is not to be written to (SAVE_TO_LIBRARY is off)';
      if (o.scanner.isRunning) return 'A scan is running; try again when it is done';
      const r = await tidyArtistFolders(o.db, o.config.musicDir, { move, log: o.log, step: ctx.step });
      if (!r.moves.length) return 'Every album is in its artist\'s folder';
      if (!move) {
        for (const m of r.moves) o.log(`folders: would move ${m.from} to ${m.to}`);
        return `${r.moves.length} album folders would move (listed in the log), e.g. ${r.moves.slice(0, 3).map((m) => `"${m.from}" to "${m.to}"`).join('; ')}`;
      }
      return `Moved ${r.moved} of ${r.moves.length} album folders, removed ${r.emptied} emptied folders${r.skipped.length ? `, ${r.skipped.length} left alone (see the log)` : ''}`;
    },
  });

  scheduler.add({
    id: 'backup',
    name: 'Back up the database',
    description:
      `Copies the database (accounts, playlists, likes, history) to ${o.config.backupDir} while the server runs, checks the copy, and keeps the newest few. ` +
      'The music and its pictures are not part of it.',
    schedule: { mode: 'daily', at: '02:30' },
    settings: [{ key: 'keep', label: 'Backups to keep', type: 'number', min: 1, max: 90, default: 10 }],
    info: () => {
      const all = listBackups(o.config.backupDir);
      return all.length ? `${all.length} kept, the newest from ${all[0]!.slice(8, 18)}` : 'No backups yet';
    },
    async run(ctx) {
      ctx.step('Copying the database');
      const r = await backupDatabase(o.db, o.config.backupDir, { keep: ctx.setting<number>('keep'), now: o.now() });
      return `${path.basename(r.file)} (${(r.bytes / 1048576).toFixed(1)} MB), ${r.kept} kept${r.removed ? `, ${r.removed} old removed` : ''}`;
    },
  });

  scheduler.add({
    id: 'lyrics',
    name: 'Fetch lyrics',
    description:
      'Looks for the lyrics of songs that have none: a .lrc beside the song, the song\'s own tags, then the lyrics server. ' +
      'A song with none is tried again daily for a week, then weekly. ' +
      'Songs that have lyrics are asked about once more, for the timing of every word, so the line fills in as it is sung.',
    schedule: { mode: 'interval', hours: 6 },
    settings: [
      { key: 'online', label: 'Ask the lyrics server', help: 'Off: only files and tags are read.', type: 'toggle', default: true },
      { key: 'perRun', label: 'Songs per run', type: 'number', min: 10, max: 100000, default: 2000 },
    ],
    info: () => {
      const c = o.lyrics.counts();
      const timed = c.timed ? `, ${c.timed.toLocaleString('en')} are timed word by word` : '';
      return `${c.withLyrics.toLocaleString('en')} of ${c.songs.toLocaleString('en')} songs have lyrics, ${c.instrumental.toLocaleString('en')} are instrumental${timed}`;
    },
    async run(ctx) {
      const ids = o.lyrics.pending(ctx.setting<number>('perRun'));
      let found = 0;
      for (const [i, id] of ids.entries()) {
        const doc = await o.lyrics.get(id, { localOnly: !ctx.setting<boolean>('online') }).catch(() => null);
        if (doc) found++;
        if (i % 20 === 0) ctx.step(`${i} of ${ids.length}`, i / ids.length);
      }
      // Then the songs that have lyrics, but not yet timed word by word. Only a server knows that.
      const perRun = ctx.setting<number>('perRun');
      const untimed = ctx.setting<boolean>('online') ? o.lyrics.pendingTiming(Math.max(0, perRun - ids.length)) : [];
      let timed = 0;
      for (const [i, id] of untimed.entries()) {
        if (await o.lyrics.askTiming(id).catch(() => false)) timed++;
        if (i % 20 === 0) ctx.step(`word timing: ${i} of ${untimed.length}`, i / untimed.length);
      }
      const said = [
        ...(ids.length ? [`${found} of ${ids.length} songs got lyrics`] : []),
        ...(untimed.length ? [`${timed} of ${untimed.length} got word timing`] : []),
      ];
      return said.join(', ') || 'Nothing to look for';
    },
  });
}
