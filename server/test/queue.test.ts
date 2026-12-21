import assert from 'node:assert/strict';
import test from 'node:test';
import {
  add, advance, back, clearUpcoming, dropRecommended, emptyQueue, insertRecommended, jump, MAX_ENTRIES, move, moveToNext, plan, recommendedWanted, remove, restore,
  setShuffle, start, upcomingCount,
  type Queue,
} from '../src/session/queue.ts';

/** Entry ids e1, e2, ...; track ids are single letters, so a queue reads as a word. */
function ids() {
  let n = 0;
  return () => `e${++n}`;
}
/** A repeatable "random": the same shuffle every run. */
function seeded(seed = 7) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}
/** The queue as text: history, [current], upcoming; "next" entries marked with ^. */
const show = (q: Queue) =>
  q.entries.map((e, i) => `${i === q.index ? '[' : ''}${e.trackId}${e.origin === 'next' ? '^' : e.origin === 'recommended' ? '*' : ''}${i === q.index ? ']' : ''}`).join(' ');
const of = (tracks: string, at = 0, newId = ids()) => start(emptyQueue(), tracks.split(''), at, false, newId, seeded());
const id = (q: Queue, track: string) => q.entries.find((e) => e.trackId === track)!.id;

test('starting something: the picked song is current, the rest follows', () => {
  assert.equal(show(of('abcd')), '[a] b c d');
  assert.equal(show(of('abcd', 2)), 'a b [c] d');
  assert.equal(show(of('abcd', 99)), 'a b c [d]');
  assert.equal(show(of('')), '');
  assert.equal(of('').index, -1);
});

test('next and previous; the end of the queue; repeat', () => {
  let q = of('abc');
  q = advance(q, true)!;
  assert.equal(show(q), 'a [b] c');
  q = advance(q, false)!;
  assert.equal(show(q), 'a b [c]');
  assert.equal(advance(q, false), null, 'nothing follows: the music stops');
  assert.equal(show(back(q)), 'a [b] c');
  assert.equal(show(back(of('abc'))), '[a] b c');

  const all: Queue = { ...q, repeat: 'all' };
  assert.equal(show(advance(all, false)!), '[a] b c');
  assert.equal(show(back({ ...of('abc'), repeat: 'all' })), 'a b [c]');

  const one: Queue = { ...of('abc', 1), repeat: 'one' };
  assert.equal(show(advance(one, false)!), 'a [b] c', 'the song ended by itself: again');
  assert.equal(show(advance(one, true)!), 'a b [c]', 'Next was pressed: on to the next');
});

test('"Add to queue" goes to the end; "Play next" after the current song and earlier "Play next" songs', () => {
  const newId = ids();
  let q = of('abc', 0, newId);
  q = add(q, ['x'], 'next', newId).queue;
  q = add(q, ['y', 'z'], 'next', newId).queue;
  q = add(q, ['q'], 'end', newId).queue;
  assert.equal(show(q), '[a] x^ y^ z^ b c q');
  // The marker goes when the song starts.
  q = advance(q, false)!;
  assert.equal(show(q), 'a [x] y^ z^ b c q');
  q = add(q, ['w'], 'next', newId).queue;
  assert.equal(show(q), 'a [x] y^ z^ w^ b c q');

  // On an empty queue the first song added becomes current.
  const fresh = add(emptyQueue(), ['m', 'n'], 'next', ids()).queue;
  assert.equal(show(fresh), '[m] n^');
  // The same song twice is two places.
  const shared = ids();
  const twice = add(of('ab', 0, shared), ['a'], 'end', shared).queue;
  assert.equal(new Set(twice.entries.map((e) => e.id)).size, 3);
});

test('a queue holds a limited number of songs', () => {
  const big = start(emptyQueue(), Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => `t${i}`), 0, false, ids(), seeded());
  assert.equal(big.entries.length, MAX_ENTRIES);
  assert.throws(() => add(big, ['one-more'], 'end', ids()), /at most/);
});

test('removing: by place; the current song gives way to the next; the last one empties the queue', () => {
  const newId = ids();
  let q = add(of('abca', 1, newId), ['x'], 'next', newId).queue;
  assert.equal(show(q), 'a [b] x^ c a');
  // The second "a", not the first.
  let r = remove(q, [q.entries[4]!.id]);
  assert.deepEqual([show(r.queue), r.removedCurrent], ['a [b] x^ c', false]);
  // History going leaves the current song current.
  r = remove(q, [q.entries[0]!.id]);
  assert.equal(show(r.queue), '[b] x^ c a');
  // The current song: the next takes over (and is no longer "next").
  r = remove(q, [id(q, 'b')]);
  assert.deepEqual([show(r.queue), r.removedCurrent], ['a [x] c a', true]);
  // Several at once, current among them.
  r = remove(q, [id(q, 'b'), id(q, 'x'), id(q, 'c')]);
  assert.equal(show(r.queue), 'a [a]');

  q = of('abc', 2);
  r = remove(q, [id(q, 'c')]);
  assert.deepEqual([r.queue.entries.length, r.queue.index, r.removedCurrent], [0, -1, true]);
  // An id that is not there (removed on another device a moment ago) changes nothing.
  assert.equal(show(remove(of('abc'), ['nope']).queue), '[a] b c');
});

test('undo: a removed entry goes back where it was', () => {
  const q = of('abcd', 2);
  const gone = q.entries[0]!;
  const without = remove(q, [gone.id]).queue;
  assert.equal(show(without), 'b [c] d');
  assert.equal(show(restore(without, gone, 0)), 'a b [c] d');
  assert.equal(show(restore(without, gone, 99)), 'b [c] d a');
  assert.equal(show(restore(q, gone, 3)), 'a b [c] d', 'already there: nothing happens');
  assert.equal(show(restore(emptyQueue(), gone, 0)), '[a]');
  // Undo of an add removes exactly the places that were added.
  const shared = ids();
  const added = add(of('ab', 0, shared), ['a', 'b'], 'end', shared);
  assert.equal(show(remove(added.queue, added.added.map((e) => e.id)).queue), '[a] b');
});

test('moving entries; the current song stays current', () => {
  const q = of('abcde', 2);
  assert.equal(show(move(q, id(q, 'e'), 0)), 'e a b [c] d');
  assert.equal(show(move(q, id(q, 'a'), 99)), 'b [c] d e a');
  assert.equal(show(move(q, id(q, 'c'), 0)), '[c] a b d e');
  assert.throws(() => move(q, 'nope', 0), /queue entry/);

  assert.equal(show(moveToNext(q, id(q, 'e'))), 'a b [c] e^ d');
  assert.equal(show(moveToNext(q, id(q, 'a'))), 'b [c] a^ d e');
  // After earlier "next" songs, like "Play next" itself.
  const two = moveToNext(moveToNext(q, id(q, 'e')), id(q, 'a'));
  assert.equal(show(two), 'b [c] e^ a^ d');
  assert.equal(show(moveToNext(q, id(q, 'c'))), 'a b [c] d e', 'the current song is already playing');
});

test('"Play now" on an entry keeps what is before it as history', () => {
  const q = of('abcd');
  assert.equal(show(jump(q, id(q, 'c'))), 'a b [c] d');
  assert.throws(() => jump(q, 'nope'), /queue entry/);
});

test('clearing removes what is coming up, not the current song or history', () => {
  assert.equal(show(clearUpcoming(of('abcd', 1))), 'a [b]');
});

test('shuffle keeps history, the current song and "Play next" songs in place; off puts everything back', () => {
  const newId = ids();
  let q = of('abcdefgh', 2, newId);
  q = add(q, ['x', 'y'], 'next', newId).queue;
  const on = setShuffle(q, true, seeded());
  assert.ok(show(on).startsWith('a b [c] x^ y^ '), show(on));
  const rest = on.entries.slice(5).map((e) => e.trackId).join('');
  assert.notEqual(rest, 'defgh');
  assert.equal([...rest].sort().join(''), 'defgh');
  assert.equal(setShuffle(on, true, seeded()), on, 'already on');

  // Play on a little, then off: the song that is playing stays, the order is the old one.
  let later = advance(advance(advance(on, false)!, false)!, false)!;
  const playing = later.entries[later.index]!;
  later = setShuffle(later, false, seeded());
  assert.equal(later.entries.map((e) => e.trackId).join(''), 'abcxydefgh');
  assert.equal(later.entries[later.index], playing);
  assert.equal(later.unshuffled, null);
});

test('edits made while shuffling survive turning it off', () => {
  const newId = ids();
  let q = setShuffle(of('abcdef', 0, newId), true, seeded());
  q = add(q, ['x'], 'next', newId).queue;
  q = add(q, ['z'], 'end', newId).queue;
  q = remove(q, [id(q, 'd')]).queue;
  assert.ok(show(q).startsWith('[a] x^ '));
  const off = setShuffle(q, false, seeded());
  // x right after the song it was put after, z at the end, d gone for good.
  assert.equal(show(off), '[a] x^ b c e f z');
});

test('starting shuffled: a picked song plays first, then everything else in a mixed order', () => {
  const q = start(emptyQueue(), 'abcdefgh'.split(''), 3, true, ids(), seeded());
  assert.equal(q.entries[0]!.trackId, 'd');
  assert.equal(q.index, 0);
  assert.equal(q.entries.map((e) => e.trackId).sort().join(''), 'abcdefgh');
  assert.equal(setShuffle(q, false, seeded()).entries.map((e) => e.trackId).join(''), 'abcdefgh');
  assert.equal(show(setShuffle(q, false, seeded())), 'a b c [d] e f g h');
  // Nothing picked ("Shuffle play" on an album): any song first.
  const any = start(emptyQueue(), 'abcdefgh'.split(''), -1, true, ids(), seeded(3));
  assert.equal(any.index, 0);
  assert.equal(any.entries.length, 8);
});

test('the plan a device plays from: the current song and those after it', () => {
  const q = of('abcde', 3);
  assert.deepEqual(plan(q, 10).map((e) => e.trackId), ['d', 'e']);
  assert.deepEqual(plan(q, 1).map((e) => e.trackId), ['d']);
  assert.deepEqual(plan({ ...q, repeat: 'all' }, 4).map((e) => e.trackId), ['d', 'e', 'a', 'b']);
  assert.deepEqual(plan(emptyQueue(), 5), []);
});

test('smart shuffle: a recommendation after every third song; turning it off takes them out again', () => {
  const newId = ids();
  let q = add(of('abcdefgh', 0, newId), ['x'], 'next', newId).queue;
  assert.equal(upcomingCount(q), 8);
  assert.equal(recommendedWanted(q), 3, 'one for every three of the seven after the "next" song');
  assert.equal(recommendedWanted(of('abcd')), 0, 'too little left to mix into');

  q = setShuffle(q, true, seeded());
  const before = show(q);
  q = insertRecommended(q, ['R', 'S', 'T'], newId);
  const shown = show(q).split(' ');
  assert.deepEqual(shown.slice(0, 2), ['[a]', 'x^']);
  assert.deepEqual([shown[5], shown[9]], ['R*', 'S*'], show(q));
  assert.equal(shown.includes('T*'), false, 'seven songs have room for two');
  assert.equal(q.smart, true);

  // One of them plays; then smart shuffle goes off: the one that played stays as history.
  q = jump(q, q.entries[5]!.id);
  const plain = dropRecommended(q);
  assert.equal(show(plain).includes('S*'), false);
  assert.ok(show(plain).includes('[R*]'));
  assert.equal(plain.smart, false);
  assert.equal(plain.shuffle, true, 'still shuffled');
  assert.equal(show(dropRecommended(insertRecommended(setShuffle(of('abcdefgh'), true, seeded()), ['R'], ids()))).includes('*'), false);
  assert.ok(before);

  // Shuffle off altogether: the old order, and no recommendations left ahead.
  const off = setShuffle(insertRecommended(setShuffle(of('abcdefgh'), true, seeded()), ['R', 'S'], ids()), false, seeded());
  assert.equal(show(off), '[a] b c d e f g h');
});
