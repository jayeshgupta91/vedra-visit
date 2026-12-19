/**
 * @file fixed-window-limiter.ts
 * @module common/rate-limit
 *
 * A fixed-window request counter with a HARD cap on the number of tracked keys (SECURITY_PLAN A1).
 * The API is one process on a 2 GB server without Redis (SYSTEM_DESIGN §12), so rate-limit state
 * is in memory, and an attacker who rotates IPs or tokens must not be able to grow it without
 * bound. `@nestjs/throttler`'s default storage has no key limit, hence this small class.
 *
 * Buckets are kept in a Map in creation order. Every bucket lives exactly one window, so the
 * oldest bucket is also the first to expire: making room sweeps expired buckets from the front
 * and, if the map is still full (a very wide attack), evicts the oldest live bucket. Eviction only
 * resets one key's count; memory never exceeds `maxKeys` buckets (~100 bytes each).
 */

/** Default cap on tracked keys: 20 000 buckets ≈ 2–3 MB. */
export const LIMITER_MAX_KEYS = 20_000;

/** Result of {@link FixedWindowLimiter.hit}. */
export type FixedWindowDecision =
  { allowed: true } | { allowed: false; retryAfterSeconds: number; resetAtMs: number };

/** One key's counter. */
interface Bucket {
  count: number;
  resetAtMs: number;
}

/** At most `limit` hits per key per fixed window, with at most `maxKeys` keys tracked. */
export class FixedWindowLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /**
   * @param limit    - Hits allowed per key per window.
   * @param windowMs - Window length in ms.
   * @param maxKeys  - Most keys tracked at once.
   */
  constructor(
    readonly limit: number,
    readonly windowMs: number,
    readonly maxKeys = LIMITER_MAX_KEYS,
  ) {}

  /** @returns Keys tracked now (for tests and diagnostics). */
  get size(): number {
    return this.buckets.size;
  }

  /**
   * Counts a hit for `key`.
   *
   * @param key   - What is limited (`ip:…`, `user:…`).
   * @param nowMs - Current time in ms (passed in so the class is pure and unit-testable).
   * @returns Allowed, or refused with the whole seconds until the window resets.
   */
  hit(key: string, nowMs: number): FixedWindowDecision {
    let bucket = this.buckets.get(key);
    if (bucket && bucket.resetAtMs <= nowMs) {
      // Expired: delete and re-create, so the Map stays in creation (= expiry) order.
      this.buckets.delete(key);
      bucket = undefined;
    }
    if (!bucket) {
      this.makeRoom(nowMs);
      bucket = { count: 0, resetAtMs: nowMs + this.windowMs };
      this.buckets.set(key, bucket);
    }
    // Refused hits are counted too (capped, so the number can't grow forever); the window
    // still resets at the same time, so a client that keeps retrying isn't locked out longer.
    if (bucket.count <= this.limit) bucket.count++;
    if (bucket.count <= this.limit) return { allowed: true };
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000)),
      resetAtMs: bucket.resetAtMs,
    };
  }

  /** Frees at least one slot when the map is full. */
  private makeRoom(nowMs: number): void {
    if (this.buckets.size < this.maxKeys) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAtMs > nowMs) break;
      this.buckets.delete(key);
    }
    if (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (!oldest.done) this.buckets.delete(oldest.value);
    }
  }
}
