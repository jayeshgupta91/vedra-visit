/**
 * @file lockout.ts
 * @module auth
 *
 * Pure lockout rules (SYSTEM_DESIGN §10), separated from the DB code so they are unit-tested:
 *   - every login attempt on an unlocked account increments `users.failed_login_count`
 *     atomically in SQL BEFORE the secret is verified (AuthService.reserveAttempt, review #2), so
 *     concurrent attempts get distinct numbers; `failedCount` below is that number;
 *   - when a failed attempt's number reaches `maxAttempts`, `locked_until = now + lockMinutes`
 *     and the counter restarts at 0, so after the lock expires the user gets a fresh set of
 *     attempts; an attempt numbered above `maxAttempts` (a parallel burst) fails and locks
 *     whatever its secret;
 *   - while `locked_until` is in the future every login is refused with 423 ACCOUNT_LOCKED,
 *     even with the right password;
 *   - a successful login resets the counter and clears the lock.
 */
import type { LockoutPolicy } from './auth.constants.js';

/** What to do after a failed attempt. */
export interface FailedAttemptDecision {
  /** True when this failure locks the account. */
  lock: boolean;
  /** Lock end when `lock` is true, otherwise null. */
  lockedUntil: Date | null;
}

/**
 * Is the account locked at `now`?
 *
 * @param lockedUntil - `users.locked_until`.
 * @param now         - Current time.
 * @returns True while the lock is in the future.
 */
export function isLocked(lockedUntil: Date | null, now: Date): boolean {
  return lockedUntil !== null && lockedUntil.getTime() > now.getTime();
}

/**
 * Seconds until the lock ends (for the 423 response's `retryAfterSeconds`), at least 1.
 *
 * @param lockedUntil - Lock end.
 * @param now         - Current time.
 * @returns Whole seconds, rounded up.
 */
export function lockRemainingSeconds(lockedUntil: Date, now: Date): number {
  return Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
}

/**
 * Decides whether a failed attempt locks the account.
 *
 * @param failedCount - The failure counter AFTER incrementing for this attempt.
 * @param now         - Current time.
 * @param policy      - Max attempts and lock duration.
 * @returns The decision.
 */
export function evaluateFailedAttempt(
  failedCount: number,
  now: Date,
  policy: LockoutPolicy,
): FailedAttemptDecision {
  if (failedCount < policy.maxAttempts) return { lock: false, lockedUntil: null };
  return { lock: true, lockedUntil: new Date(now.getTime() + policy.lockMinutes * 60_000) };
}
