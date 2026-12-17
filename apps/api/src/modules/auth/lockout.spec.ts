/**
 * @file lockout.spec.ts
 * @module auth
 *
 * Tests the pure lockout rules (SYSTEM_DESIGN §10): the Nth failure locks for the configured
 * time, the lock expires, and the 423 response's retry time is rounded up.
 */
import { describe, expect, it } from 'vitest';
import { LOCKOUT_POLICY } from './auth.constants.js';
import { evaluateFailedAttempt, isLocked, lockRemainingSeconds } from './lockout.js';

const now = new Date('2026-12-17T10:00:00.000Z');

describe('evaluateFailedAttempt', () => {
  it('does not lock before the threshold', () => {
    for (let n = 1; n < LOCKOUT_POLICY.maxAttempts; n++) {
      expect(evaluateFailedAttempt(n, now, LOCKOUT_POLICY)).toEqual({
        lock: false,
        lockedUntil: null,
      });
    }
  });

  it('locks for lockMinutes at the threshold (default 5 tries, 15 minutes)', () => {
    expect(LOCKOUT_POLICY).toEqual({ maxAttempts: 5, lockMinutes: 15 });
    const decision = evaluateFailedAttempt(5, now, LOCKOUT_POLICY);
    expect(decision.lock).toBe(true);
    expect(decision.lockedUntil?.toISOString()).toBe('2026-12-17T10:15:00.000Z');
  });

  it('also locks above the threshold (concurrent failures)', () => {
    expect(evaluateFailedAttempt(7, now, { maxAttempts: 3, lockMinutes: 1 }).lock).toBe(true);
  });
});

describe('isLocked', () => {
  it('is false without a lock or after it expired', () => {
    expect(isLocked(null, now)).toBe(false);
    expect(isLocked(new Date(now.getTime() - 1), now)).toBe(false);
    expect(isLocked(new Date(now.getTime()), now)).toBe(false);
  });

  it('is true while the lock is in the future', () => {
    expect(isLocked(new Date(now.getTime() + 1000), now)).toBe(true);
  });
});

describe('lockRemainingSeconds', () => {
  it('rounds up and is at least 1', () => {
    expect(lockRemainingSeconds(new Date(now.getTime() + 1500), now)).toBe(2);
    expect(lockRemainingSeconds(new Date(now.getTime() - 10), now)).toBe(1);
    expect(lockRemainingSeconds(new Date(now.getTime() + 15 * 60_000), now)).toBe(900);
  });
});
