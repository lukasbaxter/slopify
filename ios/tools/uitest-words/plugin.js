// A pretend lyrics source for the UI tests' fixture server: it has "Low Water"
// timed word by word and character by character, so the lyrics of that one
// song fill in as it plays. The words and line times are those of the .lrc
// beside the song (uitest-music.sh); every line is sung over three seconds.
import fs from 'node:fs';
import path from 'node:path';

export default {
  id: 'uitest-words',
  name: 'UI test word timing',
  description: 'Pretends to be a lyrics source that knows when every word of one fixture song is sung.',
  version: '1.0.0',
  setup: () => ({
    async lyrics(song) {
      if (song.title !== 'Low Water') return null;
      const lrc = fs.readFileSync(path.join(process.env.MUSIC_DIR, 'Blue Harbour/Tides/01 Low Water.lrc'), 'utf8');
      const lines = [...lrc.matchAll(/^\[(\d+):(\d+\.\d+)\](.+)$/gm)].map(([, m, s, text]) => {
        const startMs = Math.round((Number(m) * 60 + Number(s)) * 1000);
        const each = 3000 / text.length;
        const at = (i) => Math.round(startMs + i * each);
        const words = [...text.matchAll(/\S+/g)].map((w) => ({
          startMs: at(w.index), endMs: at(w.index + w[0].length), text: w[0],
          chars: [...w[0]].map((char, i) => ({ char, startMs: at(w.index + i), endMs: at(w.index + i + 1) })),
        }));
        return { startMs, endMs: startMs + 3000, text, words };
      });
      // A backing voice: the first line's last word echoed twice after it, and the second line sung in harmony.
      if (lines.length > 1) {
        const echo = lines[0].words.at(-1);
        lines[1].harmony = true;
        for (const startMs of [lines[0].endMs + 100, lines[0].endMs + 900]) {
          lines.push({ startMs, endMs: startMs + 600, text: echo.text, voice: 'backing', words: [{ startMs, endMs: startMs + 600, text: echo.text }] });
        }
      }
      return { timing: { verified: true, source: 'uitest', lines } };
    },
  }),
};
