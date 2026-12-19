/**
 * @file bounded-dedupe.ts
 * @module common/rate-limit
 *
 * "Record this security event at most once per key per window" with a hard cap on the number of
 * tracked keys. Security events (rate limit hit, blocked upload, refused origin) are audited, but
 * an attacker must not be able to flood the append-only audit table or grow this map without
 * bound (one API process on a 2 GB server, SYSTEM_DESIGN §12).
 */

/** Default cap on tracked keys (a few hundred KB at most). */
export const DEDUPE_MAX_KEYS = 5_000;

/** Bounded "once per window" filter. Pure: time is passed in, so it is unit-tested without timers. */
export class BoundedDedupe {
  /** Key → time (ms) until which another record for it is suppressed. */
  private readonly until = new Map<string, number>();

  /** @param maxKeys - Most keys tracked at once. */
  constructor(private readonly maxKeys = DEDUPE_MAX_KEYS) {}

  /** @returns Keys tracked now (for tests). */
  get size(): number {
    return this.until.size;
  }

  /**
   * Decides whether an event for `key` should be recorded now, and if so suppresses further
   * events for it until `nowMs + windowMs`.
   *
   * @param key      - What the event is about (e.g. `ip:1.2.3.4`, `user:<id>`).
   * @param windowMs - Suppression window.
   * @param nowMs    - Current time in ms.
   * @returns true when the caller should record the event.
   */
  shouldRecord(key: string, windowMs: number, nowMs: number): boolean {
    const until = this.until.get(key);
    if (until !== undefined && until > nowMs) return false;
    if (until === undefined && this.until.size >= this.maxKeys) {
      for (const [k, t] of this.until) if (t <= nowMs) this.until.delete(k);
      // Still full: every key is fresh, i.e. a very wide attack. Skip recording this one; the
      // events already recorded show that the attack is happening.
      if (this.until.size >= this.maxKeys) return false;
    }
    this.until.set(key, nowMs + windowMs);
    return true;
  }
}
