// The tasks the server ships with. Each feature adds its own here.
import type { Config } from '../core/config.ts';
import type { Scanner } from '../library/scanner.ts';
import type { Transcoder } from '../playback/transcoder.ts';
import type { Scheduler } from './scheduler.ts';

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function addBuiltinTasks(scheduler: Scheduler, o: { config: Config; scanner: Scanner; transcoder: Transcoder }) {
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
}
