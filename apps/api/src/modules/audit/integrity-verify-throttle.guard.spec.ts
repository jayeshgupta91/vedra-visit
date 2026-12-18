/**
 * @file integrity-verify-throttle.guard.spec.ts
 * @module audit
 *
 * Unit tests of the sliding-window limiter behind the integrity-verify rate limit (review n3).
 * The HTTP behaviour (429 + audit row) is covered in test/audit.int-spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from './integrity-verify-throttle.guard.js';

describe('SlidingWindowLimiter', () => {
  it('allows `limit` hits per window, then refuses with the time until a slot frees', () => {
    const limiter = new SlidingWindowLimiter(3, 60_000);
    expect(limiter.hit('t1', 0)).toEqual({ allowed: true });
    expect(limiter.hit('t1', 10_000)).toEqual({ allowed: true });
    expect(limiter.hit('t1', 20_000)).toEqual({ allowed: true });
    // The oldest hit (t=0) leaves the window at 60 s: 30 s from t=30 s.
    expect(limiter.hit('t1', 30_000)).toEqual({ allowed: false, retryAfterSeconds: 30 });
  });

  it('slides: a slot frees when the oldest hit leaves the window', () => {
    const limiter = new SlidingWindowLimiter(2, 60_000);
    limiter.hit('t1', 0);
    limiter.hit('t1', 50_000);
    expect(limiter.hit('t1', 59_999).allowed).toBe(false);
    expect(limiter.hit('t1', 60_001).allowed).toBe(true);
    expect(limiter.hit('t1', 60_002).allowed).toBe(false);
  });

  it('does not count refused hits (retrying does not extend the wait)', () => {
    const limiter = new SlidingWindowLimiter(1, 60_000);
    limiter.hit('t1', 0);
    for (let s = 1; s < 60; s++) expect(limiter.hit('t1', s * 1000).allowed).toBe(false);
    expect(limiter.hit('t1', 60_001).allowed).toBe(true);
  });

  it('keeps keys (tenants) apart', () => {
    const limiter = new SlidingWindowLimiter(1, 60_000);
    expect(limiter.hit('t1', 0).allowed).toBe(true);
    expect(limiter.hit('t2', 0).allowed).toBe(true);
    expect(limiter.hit('t1', 1).allowed).toBe(false);
  });

  it('reports at least 1 second', () => {
    const limiter = new SlidingWindowLimiter(1, 1_000);
    limiter.hit('t1', 0);
    expect(limiter.hit('t1', 999)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });
});
