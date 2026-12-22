import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseLrc, toLrc } from '../src/lyrics/lrc.ts';
import type { Found, LyricsProvider, Wanted } from '../src/lyrics/lyrics.ts';
import { cleanTiming, fromPlugin, sameWords } from '../src/lyrics/timing.ts';
import { testServer } from './helpers.ts';
import { timedLines } from './timed.ts';

const DAY = 86_400_000;
/** A reply without the even fill that is made up for lines with nothing finer: what the song itself has. */
const own = (body: { timing?: { source: string } }) => (body.timing?.source === 'estimate' ? (({ timing: _, ...rest }) => rest)(body) : body);

test('LRC: times, repeated lines, offset, tag lines', () => {
  const lines = parseLrc('\uFEFF[ar: Someone]\n[ti: Song]\n[offset: 500]\n[00:10.00]First\n[01:02.50][00:20.00]Chorus\n\n[00:15.5]Second\n[00:30:250]Odd stamp\n');
  assert.deepEqual(lines, [
    { startMs: 10_500, text: 'First' },
    { startMs: 16_000, text: 'Second' },
    { startMs: 20_500, text: 'Chorus' },
    { startMs: 30_750, text: 'Odd stamp' },
    { startMs: 63_000, text: 'Chorus' },
  ]);
  // Plain text stays in its order; a mixed file keeps untimed lines where they were.
  assert.deepEqual(parseLrc('one\ntwo'), [{ startMs: null, text: 'one' }, { startMs: null, text: 'two' }]);
  assert.deepEqual(parseLrc('[00:05.00]b\nnote\n[00:01.00]a').map((l) => l.text), ['a', 'note', 'b']);
});

test('LRC: pieces timed inside a line, down to single characters', () => {
  const [line, next] = parseLrc('[00:12.00]<00:12.00>Hel<00:12.30>lo <00:12.80>world<00:13.50>\n[00:14.00]<00:14.00>la<00:14.40>la\n');
  assert.equal(line!.text, 'Hello world');
  assert.deepEqual(line!.parts, [
    { startMs: 12_000, endMs: 12_300, text: 'Hel' },
    { startMs: 12_300, endMs: 12_800, text: 'lo ' },
    { startMs: 12_800, endMs: 13_500, text: 'world' },
  ]);
  assert.equal(line!.parts!.map((p) => p.text).join(''), 'Hello world');
  // No closing time on the last line: its last piece runs a second.
  assert.deepEqual(next!.parts!.at(-1), { startMs: 14_400, endMs: 15_400, text: 'la' });
  // No closing time, but a line follows: the piece ends there.
  assert.equal(parseLrc('[00:01.00]<00:01.00>a<00:01.50>b\n[00:03.00]c')[0]!.parts!.at(-1)!.endMs, 3000);
  // A line sung twice carries its pieces to the second time.
  const twice = parseLrc('[00:10.00][00:50.00]<00:10.00>oh <00:10.50>yeah<00:11.00>');
  assert.deepEqual(twice[1]!.parts!.map((p) => [p.startMs, p.endMs]), [[50_000, 50_500], [50_500, 51_000]]);
});

test('LRC: written back out it reads the same', () => {
  const text = '[00:12.00]<00:12.00>Hel<00:12.30>lo <00:12.80>world<00:13.50>\n[00:14.00]Plain line\n[61:01.25]Late\n';
  assert.equal(toLrc(parseLrc(text)), text);
  assert.equal(toLrc(parseLrc('just\nwords')), 'just\nwords\n');
});

/** A lyrics provider that answers from a list and records what it was asked. */
function provider(answers: Record<string, Found | null | Error>) {
  const asked: Wanted[] = [];
  const p: LyricsProvider = {
    name: 'fake',
    async find(t) {
      asked.push(t);
      const a = answers[t.title];
      if (a instanceof Error) throw a;
      return a ?? null;
    },
  };
  return { p, asked, answers };
}

async function setup(answers: Record<string, Found | null | Error> = {}, config = {}) {
  const fake = provider(answers);
  const s = await testServer(config, { lyricsProviders: [fake.p] });
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A', 'B'], album: 'One', title: 'Alpha' });
  s.music.add('A/One/02 Beta.mp3', { artists: ['A'], album: 'One', title: 'Beta' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const id = (title: string) => s.services.db.get<{ id: string }>('SELECT id FROM tracks WHERE title = ?', title)!.id;
  const get = (title: string) => s.call('GET', `/tracks/${id(title)}/lyrics`, { token });
  const lrc = (rel: string) => path.join(s.music.dir, rel);
  return { ...s, ...fake, token, id, get, lrc };
}

test('a .lrc beside the song is used, and an edit to it is noticed', async () => {
  const s = await setup();
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '[00:01.00]From the file\n');
  const first = await s.get('Alpha');
  assert.deepEqual(own(first.body), { kind: 'synced', source: 'file', lines: [{ startMs: 1000, text: 'From the file' }] });
  // Nothing finer than the line's own time: the line is filled evenly, for a line of its length.
  assert.deepEqual(first.body.timing, { verified: false, source: 'estimate', lines: [{ startMs: 1000, endMs: 2500, text: 'From the file', words: [{ startMs: 1000, endMs: 1545, text: 'From' }, { startMs: 1545, endMs: 1955, text: 'the' }, { startMs: 1955, endMs: 2500, text: 'file' }] }] });
  assert.equal(s.asked.filter((a) => !a.timed).length, 0, 'no server was asked for lyrics');
  // Opening the lyrics asks, once, for the time of every word of them.
  assert.deepEqual(s.asked.map((a) => [a.title, a.timed]), [['Alpha', true]]);
  await s.get('Alpha');
  assert.equal(s.asked.length, 1, 'not asked again at once');

  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), 'Edited, plain now\n');
  fs.utimesSync(s.lrc('A/One/01 Alpha.lrc'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual((await s.get('Alpha')).body, { kind: 'plain', source: 'file', lines: [{ startMs: null, text: 'Edited, plain now' }] });
});

test('with none beside the song, the lyrics server is asked, and its answer saved as a .lrc', async () => {
  const s = await setup({ Alpha: { kind: 'synced', lines: [{ startMs: 2000, text: 'From the server' }] } });
  const res = await s.get('Alpha');
  assert.deepEqual(own(res.body), { kind: 'synced', source: 'fake', lines: [{ startMs: 2000, text: 'From the server' }] });
  assert.deepEqual(s.asked, [{ title: 'Alpha', artist: 'A', album: 'One', durationMs: 180_000, recording: null }]);
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), '[00:02.00]From the server\n');
  // Kept: asking again does not ask the server again.
  await s.get('Alpha');
  assert.equal((s.asked as { timed?: boolean }[]).filter((a) => !a.timed).length, 1);
  assert.equal((await s.call('GET', '/tracks/nope/lyrics', { token: s.token })).status, 404);
});

test('nothing in the library is written when saving is off, and nothing there is ever overwritten', async () => {
  const off = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'words' }] } }, { saveToLibrary: false });
  assert.equal((await off.get('Alpha')).status, 200);
  assert.equal(fs.existsSync(off.lrc('A/One/01 Alpha.lrc')), false);

  const s = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'from the server' }] } });
  // An empty leftover is not lyrics, but it is still not ours to replace.
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '');
  assert.equal((await s.get('Alpha')).body.source, 'fake');
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), '');
});

test('a song with no lyrics is asked about again daily for a week, then weekly', async () => {
  const s = await setup();
  const asks = async () => {
    await s.get('Beta');
    return s.asked.length;
  };
  assert.equal((await s.get('Beta')).status, 404);
  assert.equal(await asks(), 1, 'not again at once');
  s.clock.now += DAY + 1000;
  assert.equal(await asks(), 2);
  s.clock.now += 6 * DAY;
  assert.equal(await asks(), 3);
  // That was more than a week after the first try: weekly from here.
  s.clock.now += 2 * DAY;
  assert.equal(await asks(), 3);
  s.clock.now += 5 * DAY + 1000;
  assert.equal(await asks(), 4);

  // "Look again now" does not wait for any of that.
  s.answers.Beta = { kind: 'plain', lines: [{ startMs: null, text: 'found at last' }] };
  const fresh = await s.call('POST', `/tracks/${s.id('Beta')}/lyrics/refresh`, { token: s.token });
  assert.equal(fresh.body.lines[0].text, 'found at last');
});

test('a lyrics server that is down is not taken for "no lyrics"', async () => {
  const s = await setup({ Alpha: new Error('connection refused') });
  assert.equal((await s.get('Alpha')).status, 404);
  assert.ok(s.logs.some((l) => l.includes('connection refused')));
  s.clock.now += 2 * 3_600_000;
  s.answers.Alpha = { kind: 'instrumental', lines: [] };
  assert.deepEqual((await s.get('Alpha')).body, { kind: 'instrumental', source: 'fake', lines: [] });
  assert.equal(fs.existsSync(s.lrc('A/One/01 Alpha.lrc')), false, 'nothing to save for an instrumental');
});

test('the lyrics task goes through songs without lyrics', async () => {
  const s = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'la' }] } });
  fs.writeFileSync(s.lrc('A/One/02 Beta.lrc'), '[00:01.00]beside\n');
  await s.call('POST', '/tasks/lyrics/run', { token: s.token });
  await s.services.scheduler.idle();
  const task = (await s.call('GET', '/tasks', { token: s.token })).body.find((t: { id: string }) => t.id === 'lyrics');
  // Both then have lyrics, and are asked about once more: for the timing of every word.
  assert.equal(task.lastRun.summary, '2 of 2 songs got lyrics, 0 of 2 got word timing');
  assert.equal(task.info, '2 of 2 songs have lyrics, 0 are instrumental');
  assert.deepEqual(s.asked.filter((a) => !a.timed).map((a) => a.title), ['Alpha']);
  assert.deepEqual(s.asked.filter((a) => a.timed).map((a) => a.title).sort(), ['Alpha', 'Beta']);

  // With the server switched off for the task, only files and tags are read.
  const t = await setup({ Alpha: { kind: 'plain', lines: [{ startMs: null, text: 'la' }] } });
  await t.call('PUT', '/tasks/lyrics/settings', { token: t.token, body: { values: { online: false } } });
  await t.call('POST', '/tasks/lyrics/run', { token: t.token });
  await t.services.scheduler.idle();
  assert.equal(t.asked.length, 0);
});

const WORDS: [number, string][] = [[1000, 'Hello there'], [4000, 'you']];

test('timing below the line: what a plugin gives is checked', () => {
  const [hello, you] = timedLines(WORDS);
  assert.deepEqual(cleanTiming({ verified: true, source: 'x', lines: [hello, you] }), { verified: true, source: 'x', lines: [hello, you] });
  const odd = cleanTiming({
    verified: 'yes',
    lines: [
      // Out of order; times with fractions; a word ending before it starts; characters that do not spell the word.
      { startMs: 5000.4, endMs: 5000, text: 'la la', words: [
        { startMs: 5000.4, endMs: 4000, text: 'la', chars: [{ char: 'l', startMs: 5000, endMs: 5100 }, { char: 'x', startMs: 5100, endMs: 5200 }] },
        { startMs: 5600, endMs: 5900.6, text: 'la', chars: [{ char: 'l', startMs: 5600, endMs: 5700 }, { char: 'a', startMs: 5700 }] },
        { startMs: 'soon', endMs: 1, text: 'no' }, { startMs: 1, endMs: 2, text: '  ' }, null,
      ] },
      // No time of its own: from its first word. No words: only the line is timed. Nothing at all: dropped.
      { text: 'first', words: [{ startMs: 100, endMs: 300, text: 'first' }] },
      { startMs: 9000, endMs: 9500, text: 'ooh', words: [] },
      { startMs: 9900, endMs: 9950, text: ' ', words: [] }, { startMs: -1, text: 'x', words: [] }, 'nonsense',
    ],
  });
  assert.deepEqual(odd, { verified: false, source: '', lines: [
    { startMs: 100, endMs: 300, text: 'first', words: [{ startMs: 100, endMs: 300, text: 'first' }] },
    { startMs: 5000, endMs: 5901, text: 'la la', words: [
      { startMs: 5000, endMs: 5000, text: 'la' },
      { startMs: 5600, endMs: 5901, text: 'la', chars: [{ char: 'l', startMs: 5600, endMs: 5700 }, { char: 'a', startMs: 5700, endMs: 5700 }] },
    ] },
    { startMs: 9000, endMs: 9500, text: 'ooh', words: [] },
  ] });
  // Nothing timed below the line in it: there is no such timing.
  for (const nothing of [null, {}, { lines: 'x' }, { lines: [] }, { lines: [{ startMs: 0, endMs: 9, text: 'only a line', words: [] }] }]) assert.equal(cleanTiming(nothing), null);
});

test('timing below the line: a plugin\'s answer with it, without it, and with nothing else', () => {
  const timing = { verified: true, source: 'x', lines: timedLines(WORDS) };
  // Text only, as ever: nothing is said about timing.
  assert.deepEqual(fromPlugin({ synced: '[00:01.00]Hello there' }), { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }] });
  assert.deepEqual(fromPlugin({ plain: 'Hello there', timing: null }), { kind: 'plain', lines: [{ startMs: null, text: 'Hello there' }], timing: null });
  assert.deepEqual(fromPlugin({ plain: 'Hello there\nyou', timing }), { kind: 'plain', lines: [{ startMs: null, text: 'Hello there' }, { startMs: null, text: 'you' }], timing });
  // Timing alone is lyrics too.
  assert.deepEqual(fromPlugin({ timing }), { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
  assert.equal(fromPlugin({ timing: { lines: [] } as never }), null);
  assert.deepEqual(fromPlugin({ instrumental: true, timing }), { kind: 'instrumental', lines: [] });
});

test('timing below the line counts only for the words the song has', () => {
  const timing = { verified: true, source: 'x', lines: timedLines([[0, 'Hello there, you'], [3000, 'Wait for the tide to turn again']]) };
  const lines = (...texts: string[]) => texts.map((text) => ({ startMs: null, text }));
  assert.equal(sameWords(lines('Hello there you', '', 'wait for the tide to turn again!'), timing), true);
  assert.equal(sameWords(lines('Hello there, you (oh)', 'Wait for the tide to turn'), timing), true, 'a word more or less');
  assert.equal(sameWords(lines('Hallo daar, jij', 'Wacht tot het tij weer keert'), timing), false, 'a translation');
  assert.equal(sameWords(lines('Hello'), timing), false);
  assert.equal(sameWords([], timing), false);
});

test('lyrics that come with the time of every word: served, kept in the database, and the .lrc is as plain as ever', async () => {
  const timing = { verified: true, source: 'heard', lines: timedLines(WORDS) };
  const s = await setup({
    Alpha: { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing },
    Beta: { kind: 'plain', lines: [{ startMs: null, text: 'no timing here' }], timing: null },
  });
  const res = await s.get('Alpha');
  assert.deepEqual(res.body, { kind: 'synced', source: 'fake', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), '[00:01.00]Hello there\n[00:04.00]you\n');
  assert.deepEqual(fs.readdirSync(s.lrc('A/One')).sort(), ['01 Alpha.lrc', '01 Alpha.mp3', '02 Beta.mp3']);
  // Read again, the lyrics are the file's: the timing still goes with them.
  assert.deepEqual([(await s.get('Alpha')).body.source, (await s.get('Alpha')).body.timing], ['file', timing]);
  // A shared song's lyrics carry it too; a song without has no such field.
  assert.equal('timing' in (await s.get('Beta')).body, false);

  // The source said it has no such timing for Beta: the task does not ask again at once.
  s.asked.length = 0;
  await s.call('POST', '/tasks/lyrics/run', { token: s.token });
  await s.services.scheduler.idle();
  assert.deepEqual(s.asked, []);
  const task = (await s.call('GET', '/tasks', { token: s.token })).body.find((t: { id: string }) => t.id === 'lyrics');
  assert.equal(task.info, '2 of 2 songs have lyrics, 0 are instrumental, 1 are timed word by word');

  // The file is edited to other words after the timing was made: it wins, and the timing of the old words is not shown.
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '[00:01.00]Something else entirely\n');
  fs.utimesSync(s.lrc('A/One/01 Alpha.lrc'), new Date(s.clock.now + 5000), new Date(s.clock.now + 5000));
  assert.deepEqual(own((await s.get('Alpha')).body), { kind: 'synced', source: 'file', lines: [{ startMs: 1000, text: 'Something else entirely' }] });

  // A file of other words that was there before the timing gives way to timing checked against the recording.
  fs.utimesSync(s.lrc('A/One/01 Alpha.lrc'), new Date(s.clock.now - 86_400_000), new Date(s.clock.now - 86_400_000));
  const heard = (await s.get('Alpha')).body;
  assert.deepEqual([heard.source, heard.lines.map((l: { text: string }) => l.text), 'timing' in heard], ['heard', ['Hello there', 'you'], true]);
});

test('songs that have lyrics already are asked about for the time of every word daily at first, then weekly', async () => {
  const s = await setup({ Beta: { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }] } }, { saveToLibrary: false });
  s.music.retag('A/One/01 Alpha.mp3', { mbid: '0a1b2c3d-1111-4222-8333-444455556666' });
  await s.services.scanner.scan();
  // Alpha has a .lrc of the listener's own; Beta's lyrics were fetched earlier.
  const mine = '[00:01.00]Hello there\n[00:04.00]you\n';
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), mine);
  fs.utimesSync(s.lrc('A/One/01 Alpha.lrc'), 1_700_000_500, 1_700_000_500);
  assert.equal((await s.get('Alpha')).body.source, 'file');
  assert.equal((await s.get('Beta')).body.source, 'fake');
  // (Looking at them asked for the word times already; this test is about the task.)
  s.services.db.run('DELETE FROM lyrics_timing_lookups');
  const before = fs.readdirSync(s.lrc('A/One')).sort();
  const run = async () => {
    s.asked.length = 0;
    await s.call('POST', '/tasks/lyrics/run', { token: s.token });
    await s.services.scheduler.idle();
    const task = (await s.call('GET', '/tasks', { token: s.token })).body.find((t: { id: string }) => t.id === 'lyrics');
    return [task.lastRun.summary, s.asked.filter((a) => a.timed).map((a) => a.title).sort()];
  };

  // With the lyrics server switched off for the task, nobody is asked.
  await s.call('PUT', '/tasks/lyrics/settings', { token: s.token, body: { values: { online: false } } });
  assert.deepEqual(await run(), ['Nothing to look for', []]);
  await s.call('PUT', '/tasks/lyrics/settings', { token: s.token, body: { values: { online: true } } });

  assert.deepEqual(await run(), ['0 of 2 got word timing', ['Alpha', 'Beta']]);
  assert.deepEqual(s.asked.find((a) => a.title === 'Alpha'), { title: 'Alpha', artist: 'A', album: 'One', durationMs: 180_000, recording: '0a1b2c3d-1111-4222-8333-444455556666', timed: true });
  // Nobody had it: not again at once, but the next day.
  assert.deepEqual(await run(), ['Nothing to look for', []]);
  s.clock.now += DAY + 1000;
  assert.equal((await run())[1].length, 2, 'the next day');
  // Listening to a song just asked about asks nobody.
  s.asked.length = 0;
  await s.get('Alpha');
  assert.deepEqual(s.asked, []);
  s.clock.now += 14 * DAY;
  assert.equal((await run())[1].length, 2, 'two weeks after the first try: weekly from here');
  s.clock.now += 2 * DAY;
  assert.deepEqual(await run(), ['Nothing to look for', []]);
  s.clock.now += 6 * DAY;

  // The source has got to both songs meanwhile.
  const timing = { verified: true, source: 'heard', lines: timedLines(WORDS) };
  s.answers.Alpha = { kind: 'synced', lines: [{ startMs: 900, text: 'the source\'s own lines are not taken' }], timing };
  s.answers.Beta = s.answers.Alpha;
  assert.deepEqual(await run(), ['2 of 2 got word timing', ['Alpha', 'Beta']]);
  assert.deepEqual((await s.get('Alpha')).body, { kind: 'synced', source: 'file', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
  assert.deepEqual((await s.get('Beta')).body, { kind: 'synced', source: 'fake', lines: [{ startMs: 1000, text: 'Hello there' }, { startMs: 4000, text: 'you' }], timing });
  // Found: never asked again.
  s.clock.now += 400 * DAY;
  assert.deepEqual(s.services.lyrics.pendingTiming(10), []);
  // Nothing was written into the music folder, and the listener's .lrc is as it was.
  assert.deepEqual(fs.readdirSync(s.lrc('A/One')).sort(), before);
  assert.equal(fs.readFileSync(s.lrc('A/One/01 Alpha.lrc'), 'utf8'), mine);
  assert.equal(Math.floor(fs.statSync(s.lrc('A/One/01 Alpha.lrc')).mtimeMs / 1000), 1_700_000_500);
});

test('a source that is down when asked for word timing is asked again within the hour, and "look again now" asks at once', async () => {
  const s = await setup({}, { saveToLibrary: false });
  fs.writeFileSync(s.lrc('A/One/01 Alpha.lrc'), '[00:01.00]Hello there\n[00:04.00]you\n');
  await s.get('Alpha');
  s.answers.Alpha = new Error('connection refused');
  assert.equal(await s.services.lyrics.askTiming(s.id('Alpha')), false);
  assert.deepEqual(s.services.lyrics.pendingTiming(10), []);
  s.clock.now += 3_600_000;
  assert.deepEqual(s.services.lyrics.pendingTiming(10), [s.id('Alpha')]);

  s.clock.now -= 1000;
  const timing = { verified: false, source: 'guessed', lines: timedLines(WORDS) };
  s.answers.Alpha = { kind: 'synced', lines: [], timing };
  const fresh = await s.call('POST', `/tracks/${s.id('Alpha')}/lyrics/refresh`, { token: s.token });
  assert.deepEqual([fresh.body.source, fresh.body.timing], ['file', timing]);
});

test('lines with nothing finer are filled evenly until the next line, and unchecked timing is asked about again', async () => {
  const { estimated } = await import('../src/lyrics/timing.ts');
  const got = estimated([{ startMs: 1000, text: 'Hello there' }, { startMs: 2000, text: '' }, { startMs: 2200, text: 'A very long line that would take far longer than the eight seconds a line may last, sung alone at the end' }, { startMs: null, text: 'no time' }])!;
  assert.deepEqual(got.lines[0], { startMs: 1000, endMs: 2000, text: 'Hello there', words: [{ startMs: 1000, endMs: 1500, text: 'Hello' }, { startMs: 1500, endMs: 2000, text: 'there' }] });
  assert.deepEqual(got.lines[1], { startMs: 2000, endMs: 2000, text: '', words: [] });
  assert.equal(got.lines[2]!.endMs, 10_200);
  assert.equal(got.lines.length, 3);
  assert.equal(estimated([{ startMs: null, text: 'plain' }]), null);

  // Timing a source has not checked is kept, and bettered when the source has checked it two days on.
  const w = (text: string, startMs: number) => ({ text, startMs, endMs: startMs + 300 });
  const lines = [{ startMs: 1000, endMs: 2000, text: 'Hello there', words: [w('Hello', 1000), w('there', 1400)] }];
  const s = await setup({ Alpha: { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }], timing: { verified: false, source: 'heard', lines } } }, { saveToLibrary: false });
  assert.equal((await s.get('Alpha')).body.timing.verified, false);
  s.answers.Alpha = { kind: 'synced', lines: [{ startMs: 1000, text: 'Hello there' }], timing: { verified: true, source: 'heard', lines } };
  s.clock.now += DAY;
  assert.equal((await s.get('Alpha')).body.timing.verified, false, 'not asked again yet');
  s.clock.now += DAY + 1000;
  assert.equal((await s.get('Alpha')).body.timing.verified, true);
});
