/**
 * @file bounded-throttler-storage.ts
 * @module common/rate-limit
 *
 * A `@nestjs/throttler` storage with a hard cap on tracked keys (SECURITY_PLAN A5). The library's
 * default in-memory storage only sweeps idle keys once a minute and has no size limit, and the
 * per-account login limit keys on a value the caller chooses (the login identifier), so a script
 * could create keys as fast as it can send requests. Fixed windows: the first hit of a key opens a
 * window of `ttl` ms; once the hits exceed `limit` the key is blocked until the window ends.
 *
 * All auth throttlers use the same ttl (60 s), so keys sit in the Map in expiry order: making room
 * sweeps expired keys from the front and, if still full, evicts the oldest live key (which only
 * resets that key's count). One API process (SYSTEM_DESIGN §12), so no shared store is needed.
 */
import type { ThrottlerStorage } from '@nestjs/throttler';
import { LIMITER_MAX_KEYS } from './fixed-window-limiter.js';

/** The record `ThrottlerStorage.increment` returns (times in whole seconds). */
export interface BoundedThrottlerRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/** One key's window. */
interface Entry {
  hits: number;
  expiresAt: number;
  blockExpiresAt: number;
}

/** Bounded fixed-window storage for the auth throttlers. */
export class BoundedThrottlerStorage implements ThrottlerStorage {
  private readonly entries = new Map<string, Entry>();

  /**
   * @param maxKeys - Most keys tracked at once.
   * @param now     - Clock (tests pass a fake one).
   */
  constructor(
    private readonly maxKeys = LIMITER_MAX_KEYS,
    private readonly now: () => number = Date.now,
  ) {}

  /** @returns Keys tracked now (for tests). */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Counts a hit (the library's contract).
   *
   * @param key           - Throttler key (hash of route + throttler + tracker).
   * @param ttl           - Window length in ms.
   * @param limit         - Hits allowed per window.
   * @param blockDuration - How long a key stays blocked once over the limit, in ms.
   * @returns Hits so far and the block state.
   */
  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<BoundedThrottlerRecord> {
    const now = this.now();
    let entry = this.entries.get(key);
    if (entry && entry.expiresAt <= now && entry.blockExpiresAt <= now) {
      this.entries.delete(key);
      entry = undefined;
    }
    if (!entry) {
      this.makeRoom(now);
      entry = { hits: 0, expiresAt: now + ttl, blockExpiresAt: 0 };
      this.entries.set(key, entry);
    }
    // Capped so the counter can't grow forever while blocked.
    if (entry.hits <= limit) entry.hits++;
    if (entry.hits > limit && entry.blockExpiresAt <= now) {
      entry.blockExpiresAt = now + blockDuration;
    }
    const isBlocked = entry.blockExpiresAt > now;
    return Promise.resolve({
      totalHits: entry.hits,
      timeToExpire: Math.max(0, Math.ceil((entry.expiresAt - now) / 1000)),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil((entry.blockExpiresAt - now) / 1000) : 0,
    });
  }

  /** Frees at least one slot when the map is full. */
  private makeRoom(now: number): void {
    if (this.entries.size < this.maxKeys) return;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt > now || entry.blockExpiresAt > now) break;
      this.entries.delete(key);
    }
    if (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }
}
