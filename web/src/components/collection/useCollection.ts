// What the pages that are a list of songs (album, playlist, Liked Songs, a
// mix, a radio) have in common: asking for their data, and playing from it.
import type { Track } from '@slopify/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { intents, type SessionState } from '../../state/session.ts';
import { notify } from '../../state/ui.ts';

export type PlaySource = Parameters<typeof intents.play>[0]['source'];

/** One line of a page's list. */
export interface Row {
  key: string;
  track: Track;
  /** Its place in the whole list, also when the list is shown filtered or sorted. */
  index: number;
  /** The place in a playlist, not the song: a song can be there twice. */
  itemId?: string;
  addedAt?: number;
}

export const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const told = (e: unknown) => notify(said(e));

/** Whether the session is playing from this page. */
export function sameSource(ctx: SessionState['context'] | undefined, source: PlaySource | null): boolean {
  if (!ctx || !source || ctx.kind !== source.kind) return false;
  switch (source.kind) {
    case 'liked':
    case 'library': return true;
    case 'radio': return ctx.id === `${source.seed.kind}:${source.seed.id}`;
    // A list of songs has no id: it is known by the name it was played under.
    case 'tracks': return !!source.name && ctx.name === source.name;
    default: return ctx.id === source.id;
  }
}

export const playAll = (source: PlaySource) => void intents.play({ source }).catch(told);

/** Plays the page from one of its rows. `byPlace`: the list can hold a song twice, so say which place. */
export const playRow = (source: PlaySource, row: Row, byPlace = false) =>
  void intents.play({ source, startTrackId: row.track.id, ...(byPlace ? { startIndex: row.index } : {}) }).catch(told);

export interface Loaded<T> {
  data: T | null;
  loading: boolean;
  /** Why the last try failed. What was loaded before stays in `data`. */
  error: string | null;
  /** Asks again; what is shown stays until the answer is in. */
  reload: () => Promise<void>;
  /** Changes what is shown, ahead of the server. */
  change: (fn: (before: T) => T) => void;
}

/** A page's data, asked for when the page opens. */
export function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null });
  const latest = useRef(load);
  latest.current = load;
  // An older answer must never overwrite a newer one.
  const turn = useRef(0);
  const reload = useCallback(() => {
    const mine = ++turn.current;
    return latest.current().then(
      (data) => { if (mine === turn.current) setState({ data, loading: false, error: null }); },
      (e: unknown) => { if (mine === turn.current) setState((s) => ({ ...s, loading: false, error: said(e) })); },
    );
  }, []);
  useEffect(() => {
    void reload();
    return () => { turn.current++; };
  }, [reload]);
  const change = useCallback((fn: (before: T) => T) => setState((s) => (s.data === null ? s : { ...s, data: fn(s.data) })), []);
  return { ...state, reload, change };
}
