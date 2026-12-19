/**
 * @file fixed-window-limiter.spec.ts
 * @module common/rate-limit
 *
 * Unit tests of the bounded fixed-window limiter (SECURITY_PLAN A1): the N+1th hit in a window is
 * refused with a Retry-After, the window resets, keys are independent, and the store never grows
 * past its cap even when 25 000 different keys arrive within one window.
 */
import { describe, expect, it } from 'vitest';
import { FixedWindowLimiter } from './fixed-window-limiter.js';

describe('FixedWindowLimiter', () => {
  it('allows `limit` hits per window and refuses the next with a retry time', () => {
    const l = new FixedWindowLimiter(3, 60_000);
    for (let i = 0; i < 3; i++) expect(l.hit('ip:a', 1_000).allowed).toBe(true);
    const refused = l.hit('ip:a', 31_000);
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 30, resetAtMs: 61_000 });
    // Another key is independent.
    expect(l.hit('ip:b', 31_000).allowed).toBe(true);
    // The window resets.
    expect(l.hit('ip:a', 61_000).allowed).toBe(true);
  });

  it('keeps refusing until the reset, without extending the window', () => {
    const l = new FixedWindowLimiter(1, 10_000);
    expect(l.hit('k', 0).allowed).toBe(true);
    for (let t = 1; t < 10_000; t += 1_000) expect(l.hit('k', t).allowed).toBe(false);
    expect(l.hit('k', 10_000).allowed).toBe(true);
  });

  it('never tracks more than maxKeys (25 000 keys into a 20 000 cap)', () => {
    const l = new FixedWindowLimiter(5, 60_000, 20_000);
    for (let i = 0; i < 25_000; i++) l.hit(`ip:${i}`, 1_000 + i);
    expect(l.size).toBe(20_000);
  });

  it('frees expired keys first when full', () => {
    const l = new FixedWindowLimiter(5, 1_000, 3);
    l.hit('a', 0);
    l.hit('b', 0);
    l.hit('c', 500);
    // At t=1000 a and b have expired: both are swept, c stays.
    l.hit('d', 1_000);
    expect(l.size).toBe(2);
    // c still has its count (not evicted).
    for (let i = 0; i < 4; i++) expect(l.hit('c', 1_100).allowed).toBe(true);
    expect(l.hit('c', 1_100).allowed).toBe(false);
  });
});
