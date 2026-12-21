// The rules of a play queue, as plain functions over plain data. No
// database, no network, no clock: every client used to carry its own copy
// of these rules (three copies, which drifted); now there is this one.
//
// A queue is a list of entries. An entry is one place in the queue, with
// its own id: the same song can be there twice, and every edit names the
// place, never a position that another device may have moved meanwhile.
// Entries before the current one are history, those after it are coming up.
import { badRequest, notFound } from '../core/errors.ts';

export const MAX_ENTRIES = 5000;

export type Origin =
  /** Part of what was picked (the album, the playlist). */
  | 'context'
  /** Put in by "Play next": plays before the rest, in the order chosen, also when shuffling. */
  | 'next'
  /** Put in by "Add to queue". */
  | 'queue'
  /** Added by the server so the music does not stop. */
  | 'autoplay'
  /** Mixed in by smart shuffle. Taken out again when smart shuffle is turned off. */
  | 'recommended';

export interface Entry { id: string; trackId: string; origin: Origin }
export type Repeat = 'off' | 'all' | 'one';

export interface Queue {
  entries: Entry[];
  /** The current entry, or -1 when there is none. */
  index: number;
  repeat: Repeat;
  shuffle: boolean;
  /** While shuffling: the entry ids in their unshuffled order, to go back to. */
  unshuffled: string[] | null;
  /** Smart shuffle: shuffling, with recommendations mixed in. */
  smart: boolean;
}

export const emptyQueue = (): Queue => ({ entries: [], index: -1, repeat: 'off', shuffle: false, unshuffled: null, smart: false });

export type Random = () => number;
type NewId = () => string;

const current = (q: Queue): Entry | null => q.entries[q.index] ?? null;

function shuffled<T>(list: T[], random: Random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const find = (q: Queue, entryId: string): number => {
  const i = q.entries.findIndex((e) => e.id === entryId);
  if (i < 0) throw notFound('queue entry');
  return i;
};

/** Where "play next" puts things: after the current entry and after earlier "play next" entries. */
function nextBoundary(q: Queue): number {
  let i = q.index + 1;
  while (q.entries[i]?.origin === 'next') i++;
  return i;
}

/** Replaces the queue with something newly picked, current entry at `startAt`. */
export function start(q: Queue, trackIds: string[], startAt: number, shuffle: boolean, newId: NewId, random: Random): Queue {
  const entries: Entry[] = trackIds.slice(0, MAX_ENTRIES).map((trackId) => ({ id: newId(), trackId, origin: 'context' }));
  const next: Queue = { entries, index: entries.length ? Math.min(Math.max(0, startAt), entries.length - 1) : -1, repeat: q.repeat, shuffle: false, unshuffled: null, smart: false };
  if (!shuffle || !entries.length) return next;
  // Shuffle from a pick: a song that was chosen plays first; with none chosen, any.
  if (startAt < 0) next.index = Math.floor(random() * entries.length);
  const first = entries[next.index]!;
  return setShuffle({ ...next, entries: [first, ...entries.filter((e) => e !== first)], index: 0, unshuffled: null }, true, random, entries.map((e) => e.id));
}

/**
 * Shuffle on: history and the current entry stay, "play next" entries stay
 * next in their order, everything after is shuffled. Shuffle off: back to
 * the order from before, at the entry that is playing.
 */
export function setShuffle(q: Queue, on: boolean, random: Random, originalOrder?: string[]): Queue {
  if (on === q.shuffle) return q;
  if (on) {
    const boundary = nextBoundary(q);
    return {
      ...q,
      shuffle: true,
      unshuffled: originalOrder ?? q.entries.map((e) => e.id),
      entries: [...q.entries.slice(0, boundary), ...shuffled(q.entries.slice(boundary), random)],
    };
  }
  q = dropRecommended(q);
  const place = new Map((q.unshuffled ?? []).map((id, i) => [id, i]));
  const playing = current(q);
  // Anything the saved order does not know (it should know everything) keeps its place at the end.
  const entries = [...q.entries].sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity));
  return { ...q, shuffle: false, smart: false, unshuffled: null, entries, index: playing ? entries.indexOf(playing) : -1 };
}

/** "Add to queue" (the end) or "Play next". On an empty queue the first added becomes current. */
export function add(q: Queue, trackIds: string[], where: 'next' | 'end', newId: NewId, origin?: Origin): { queue: Queue; added: Entry[] } {
  if (q.entries.length + trackIds.length > MAX_ENTRIES) throw badRequest(`A queue holds at most ${MAX_ENTRIES} songs`);
  const added: Entry[] = trackIds.map((trackId) => ({ id: newId(), trackId, origin: origin ?? (where === 'next' ? 'next' : 'queue') }));
  const at = where === 'next' ? nextBoundary(q) : q.entries.length;
  const entries = [...q.entries.slice(0, at), ...added, ...q.entries.slice(at)];
  let unshuffled = q.unshuffled;
  if (unshuffled) {
    // In the unshuffled order too: right after the current entry, or at the end.
    const ids = added.map((e) => e.id);
    const after = where === 'next' && current(q) ? unshuffled.indexOf(current(q)!.id) + 1 : unshuffled.length;
    unshuffled = [...unshuffled.slice(0, after), ...ids, ...unshuffled.slice(after)];
  }
  const queue: Queue = { ...q, entries, unshuffled, index: q.index < 0 && entries.length ? 0 : q.index };
  // What became current by being first in an empty queue is no longer "next".
  if (q.index < 0 && queue.entries[0]) queue.entries[0] = { ...queue.entries[0], origin: 'queue' };
  return { queue, added };
}

/**
 * Takes entries out. When the current one goes, the one after it becomes
 * current; when nothing follows, the queue is emptied, so old history is
 * not mistaken for what is coming up. `removedCurrent` tells the caller
 * that what is playing changed.
 */
export function remove(q: Queue, entryIds: string[]): { queue: Queue; removedCurrent: boolean } {
  const gone = new Set(entryIds);
  const playing = current(q);
  const removedCurrent = !!playing && gone.has(playing.id);
  const entries = q.entries.filter((e) => !gone.has(e.id));
  const unshuffled = q.unshuffled?.filter((id) => !gone.has(id)) ?? null;
  if (!removedCurrent) return { queue: { ...q, entries, unshuffled, index: playing ? entries.indexOf(playing) : -1 }, removedCurrent };
  const following = q.entries.slice(q.index + 1).find((e) => !gone.has(e.id));
  if (!following) return { queue: { ...emptyQueue(), repeat: q.repeat }, removedCurrent };
  return { queue: started({ ...q, entries, unshuffled, index: entries.indexOf(following) }), removedCurrent };
}

/** Removes everything coming up. */
export function clearUpcoming(q: Queue): Queue {
  const entries = q.entries.slice(0, q.index + 1);
  const kept = new Set(entries.map((e) => e.id));
  return { ...q, entries, unshuffled: q.unshuffled?.filter((id) => kept.has(id)) ?? null };
}

/** Puts an entry back (undo of a removal) at a position, clamped to the queue. */
export function restore(q: Queue, entry: Entry, at: number): Queue {
  if (q.entries.some((e) => e.id === entry.id)) return q;
  if (q.entries.length >= MAX_ENTRIES) throw badRequest(`A queue holds at most ${MAX_ENTRIES} songs`);
  const i = Math.min(Math.max(0, at), q.entries.length);
  const entries = [...q.entries.slice(0, i), entry, ...q.entries.slice(i)];
  return {
    ...q,
    entries,
    unshuffled: q.unshuffled ? [...q.unshuffled, entry.id] : null,
    index: q.index < 0 ? 0 : i <= q.index ? q.index + 1 : q.index,
  };
}

/** Moves an entry to a position in the play order. The current entry stays current wherever it lands. */
export function move(q: Queue, entryId: string, to: number): Queue {
  const from = find(q, entryId);
  const playing = current(q);
  const entries = [...q.entries];
  const [entry] = entries.splice(from, 1);
  entries.splice(Math.min(Math.max(0, to), entries.length), 0, entry!);
  return { ...q, entries, index: playing ? entries.indexOf(playing) : -1 };
}

/** "Move to next": an entry already in the queue goes to where "Play next" puts things. */
export function moveToNext(q: Queue, entryId: string): Queue {
  const from = find(q, entryId);
  if (from === q.index) return q;
  const entries = [...q.entries];
  const [entry] = entries.splice(from, 1);
  const base: Queue = { ...q, entries, index: from < q.index ? q.index - 1 : q.index };
  const at = nextBoundary(base);
  entries.splice(at, 0, { ...entry!, origin: 'next' });
  return base;
}

/** An entry that starts playing stops being "next": it is simply the current one. */
function started(q: Queue): Queue {
  const entry = current(q);
  if (!entry || entry.origin !== 'next') return q;
  const entries = [...q.entries];
  entries[q.index] = { ...entry, origin: 'queue' };
  return { ...q, entries };
}

/** "Play now" on an entry: it becomes current; what was before it is history. */
export function jump(q: Queue, entryId: string): Queue {
  return started({ ...q, index: find(q, entryId) });
}

/**
 * What follows the current entry. `byUser`: Next was pressed, which leaves
 * a song on repeat; otherwise the song ended by itself and "repeat one"
 * plays it again. Null: there is nothing to go to; the music stops.
 */
export function advance(q: Queue, byUser: boolean): Queue | null {
  if (q.index < 0) return null;
  if (!byUser && q.repeat === 'one') return q;
  if (q.index + 1 < q.entries.length) return started({ ...q, index: q.index + 1 });
  if (q.repeat !== 'off' && q.entries.length) return started({ ...q, index: 0 });
  return null;
}

/** The entry before, or the same one when there is none before it. */
export function back(q: Queue): Queue {
  if (q.index <= 0) return q.repeat === 'all' && q.entries.length > 1 && q.index === 0 ? { ...q, index: q.entries.length - 1 } : q;
  return { ...q, index: q.index - 1 };
}

/** The entries from the current one on, as far as a device needs to keep playing by itself. */
export function plan(q: Queue, count: number): Entry[] {
  if (q.index < 0) return [];
  const ahead = q.entries.slice(q.index, q.index + count);
  // Going round: what comes after the end is the start.
  if (q.repeat === 'all' && ahead.length < count) ahead.push(...q.entries.slice(0, Math.min(q.index, count - ahead.length)));
  return ahead;
}

// --- smart shuffle -----------------------------------------------------------

/** How many recommendations smart shuffle wants for the songs coming up: one for every three, at most 40. */
export function recommendedWanted(q: Queue): number {
  const upcoming = q.entries.length - nextBoundary(q);
  return upcoming >= 4 ? Math.min(40, Math.ceil(upcoming / 3)) : 0;
}

/** Mixes recommendations into what is coming up: one after every third song. */
export function insertRecommended(q: Queue, trackIds: string[], newId: NewId): Queue {
  const boundary = nextBoundary(q);
  const upcoming = q.entries.slice(boundary);
  const mixed: Entry[] = [];
  let used = 0;
  upcoming.forEach((entry, i) => {
    mixed.push(entry);
    if (i % 3 === 2 && used < trackIds.length && q.entries.length + used < MAX_ENTRIES) {
      mixed.push({ id: newId(), trackId: trackIds[used++]!, origin: 'recommended' });
    }
  });
  return { ...q, smart: true, entries: [...q.entries.slice(0, boundary), ...mixed] };
}

/** Takes out the recommendations that have not played yet. */
export function dropRecommended(q: Queue): Queue {
  const playing = current(q);
  const entries = q.entries.filter((e, i) => e.origin !== 'recommended' || i <= q.index);
  return { ...q, smart: false, entries, index: playing ? entries.indexOf(playing) : -1 };
}

/** How many songs are left after the current one. */
export const upcomingCount = (q: Queue): number => (q.index < 0 ? 0 : q.entries.length - q.index - 1);
