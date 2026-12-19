/**
 * @file bounded-throttler-storage.spec.ts
 * @module common/rate-limit
 *
 * Unit tests of the bounded throttler storage (SECURITY_PLAN A5): blocks after the limit until
 * the block ends, then starts a fresh window; never tracks more than its key cap.
 */
import { describe, expect, it } from 'vitest';
import { BoundedThrottlerStorage } from './bounded-throttler-storage.js';

describe('BoundedThrottlerStorage', () => {
  it('blocks above the limit until the block expires, then starts a new window', async () => {
    let now = 0;
    const s = new BoundedThrottlerStorage(100, () => now);
    for (let i = 1; i <= 3; i++) {
      expect(await s.increment('k', 60_000, 3, 60_000)).toMatchObject({
        totalHits: i,
        isBlocked: false,
      });
    }
    now = 10_000;
    expect(await s.increment('k', 60_000, 3, 60_000)).toMatchObject({
      isBlocked: true,
      timeToBlockExpire: 60,
    });
    now = 69_999;
    expect((await s.increment('k', 60_000, 3, 60_000)).isBlocked).toBe(true);
    now = 70_000;
    expect(await s.increment('k', 60_000, 3, 60_000)).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
  });

  it('never tracks more than maxKeys', async () => {
    let now = 0;
    const s = new BoundedThrottlerStorage(1_000, () => now);
    for (let i = 0; i < 5_000; i++) {
      now = i;
      await s.increment(`acct:${i}`, 60_000, 5, 60_000);
    }
    expect(s.size).toBe(1_000);
  });
});
