/**
 * @file lockout.spec.ts
 * @module auth
 *
 * Tests the growing sign-in delay (SECURITY_PLAN A6, ADR-047): the free attempts, the doubling
 * wait and its cap, the retry time of the 429, and the bounded registry of clients that tried a
 * sign-in without success (clean / not clean, success clears, expiry, size cap, no plain
 * identifier in the keys).
 */
import { describe, expect, it } from 'vitest';
import { LOCKOUT_POLICY } from './auth.constants.js';
import {
  LoginFailureRegistry,
  backoffSeconds,
  delayRemainingSeconds,
  isLocked,
  loginFailureKey,
} from './lockout.js';

const now = new Date('2026-12-17T10:00:00.000Z');

describe('backoffSeconds', () => {
  it('has no wait before the threshold (default 5 attempts, 5 minutes cap)', () => {
    expect(LOCKOUT_POLICY).toEqual({ maxAttempts: 5, maxDelayMinutes: 5 });
    for (let n = 1; n < 5; n++) expect(backoffSeconds(n, LOCKOUT_POLICY)).toBe(0);
  });

  it('doubles from 1 s at the threshold and stops at the cap', () => {
    const waits = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) =>
      backoffSeconds(n, LOCKOUT_POLICY),
    );
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
    expect(backoffSeconds(10_000, LOCKOUT_POLICY)).toBe(300);
    expect(backoffSeconds(4, { maxAttempts: 3, maxDelayMinutes: 1 })).toBe(2);
    expect(backoffSeconds(40, { maxAttempts: 3, maxDelayMinutes: 1 })).toBe(60);
  });
});

describe('isLocked / delayRemainingSeconds', () => {
  it('is false without a wait or after it ended, true while it runs', () => {
    expect(isLocked(null, now)).toBe(false);
    expect(isLocked(new Date(now.getTime() - 1), now)).toBe(false);
    expect(isLocked(new Date(now.getTime()), now)).toBe(false);
    expect(isLocked(new Date(now.getTime() + 1000), now)).toBe(true);
  });

  it('rounds the remaining wait up and is at least 1', () => {
    expect(delayRemainingSeconds(new Date(now.getTime() + 1500), now)).toBe(2);
    expect(delayRemainingSeconds(new Date(now.getTime() - 10), now)).toBe(1);
    expect(delayRemainingSeconds(new Date(now.getTime() + 300_000), now)).toBe(300);
  });
});

describe('LoginFailureRegistry', () => {
  it('a client is clean until it tries, and clean again after a success', () => {
    const reg = new LoginFailureRegistry(10, 60_000);
    const key = loginFailureKey('guard@x.test', '10.0.0.1');
    expect(reg.isClean(key, 0)).toBe(true);
    reg.recordAttempt(key, 0);
    expect(reg.isClean(key, 1)).toBe(false);
    // Another client of the same sign-in, and the same client of another sign-in, stay clean.
    expect(reg.isClean(loginFailureKey('guard@x.test', '10.0.0.2'), 1)).toBe(true);
    expect(reg.isClean(loginFailureKey('other@x.test', '10.0.0.1'), 1)).toBe(true);
    reg.clear(key);
    expect(reg.isClean(key, 2)).toBe(true);
  });

  it('forgets a client after the time to live', () => {
    const reg = new LoginFailureRegistry(10, 60_000);
    reg.recordAttempt('k', 0);
    expect(reg.isClean('k', 59_999)).toBe(false);
    expect(reg.isClean('k', 60_000)).toBe(true);
  });

  it('never holds more than its cap (sweeps expired, then evicts the oldest)', () => {
    const reg = new LoginFailureRegistry(1_000, 60_000);
    for (let i = 0; i < 25_000; i++) reg.recordAttempt(`k${i}`, i);
    expect(reg.size).toBe(1_000);
    // The newest are kept; the oldest were evicted (they simply count as clean again).
    expect(reg.isClean('k24999', 25_000)).toBe(false);
    expect(reg.isClean('k0', 25_000)).toBe(true);
  });

  it('keys never contain the plain email or mobile', () => {
    const key = loginFailureKey('9820011010', '10.0.0.1');
    expect(key).not.toContain('9820011010');
    expect(key).toMatch(/^[0-9a-f]{64}\|10\.0\.0\.1$/);
    expect(loginFailureKey('9820011010', null)).toMatch(/\|unknown$/);
  });
});
