// The tasks the server ships with. Each feature adds its own here.
import type { Config } from '../core/config.ts';
import type { Scanner } from '../library/scanner.ts';
import type { Loudness } from '../playback/loudness.ts';
import type { Transcoder } from '../playback/transcoder.ts';
import type { Scheduler } from './scheduler.ts';

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function addBuiltinTasks(scheduler: Scheduler, o: { config: Config; scanner: Scanner; transcoder: Transcoder; loudness: Loudness }) {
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
}
