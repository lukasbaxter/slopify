// Tells an account's other devices that something of theirs changed, so
// they read it again. The session socket listens here; nothing else does.

export interface Change {
  /** What changed: "likes", "playlists", "prefs", ... (the route's `changes`). */
  topic: string;
  /**
   * The "x-change-id" header of the request that made the change, if it sent
   * one. The device that made the change recognises its own and skips it.
   */
  changeId: string | null;
}

type Listener = (change: Change) => void;

export class Events {
  private readonly listeners = new Map<string, Set<Listener>>();

  /** Returns the function that stops listening. */
  subscribe(userId: string, listener: Listener): () => void {
    const set = this.listeners.get(userId) ?? new Set();
    this.listeners.set(userId, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(userId);
    };
  }

  emit(userId: string, change: Change) {
    for (const listener of this.listeners.get(userId) ?? []) listener(change);
  }
}
