// Two small guards for the parts of the server that strangers can reach.

/** At most `max` tries per key in a time window. */
export class RateLimit {
  private readonly tries = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(max: number, windowMs: number, now: () => number) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Counts a try. False: over the limit. */
  allow(key: string): boolean {
    const now = this.now();
    // Forget what is over, so the list cannot grow without end.
    if (this.tries.size > 5000) {
      for (const [k, list] of this.tries) if (list.every((t) => now - t >= this.windowMs)) this.tries.delete(k);
    }
    const recent = (this.tries.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.tries.set(key, recent);
      return false;
    }
    recent.push(now);
    this.tries.set(key, recent);
    return true;
  }
}

/** At most `total` things going on at once, and `perKey` for one key (one visitor). */
export class Gate {
  private readonly counts = new Map<string, number>();
  private running = 0;
  private readonly total: number;
  private readonly perKey: number;

  constructor(total: number, perKey: number) {
    this.total = total;
    this.perKey = perKey;
  }

  /** Returns the function that gives the place back (safe to call twice), or null when full. */
  enter(key: string): (() => void) | null {
    const mine = this.counts.get(key) ?? 0;
    if (this.running >= this.total || mine >= this.perKey) return null;
    this.running++;
    this.counts.set(key, mine + 1);
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.running--;
      const n = (this.counts.get(key) ?? 1) - 1;
      if (n > 0) this.counts.set(key, n);
      else this.counts.delete(key);
    };
  }
}
