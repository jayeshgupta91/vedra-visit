/**
 * @file lockout.ts
 * @module auth
 *
 * Growing sign-in delay after wrong passwords (SECURITY_PLAN A6, ADR-047; replaces the full
 * account lock of ADR-030). Pure rules plus a small bounded in-memory registry, separated from
 * the DB code so they are unit-tested.
 *
 * Why not a lock: anyone who knows a guard's mobile number could lock the guard out (and stop
 * check-ins at a gate) by typing wrong passwords. Now:
 *   - every attempt is counted in `users.failed_login_count` atomically BEFORE the password is
 *     verified (AuthService.reserveAttempt; a parallel burst gets distinct numbers, ADR-030);
 *   - the first `maxAttempts - 1` attempts after a success are free. Attempt number
 *     n >= maxAttempts sets `users.locked_until` (here: "next try allowed at") to
 *     now + {@link backoffSeconds}(n): 1 s, 2 s, 4 s … capped at `maxDelayMinutes`. It is set
 *     when the attempt is reserved, so of a parallel burst only one attempt per wait gets through;
 *   - while the wait runs, attempts are refused without verification (429 LOGIN_DELAYED), EXCEPT
 *     from a client that has not tried this sign-in since its last success ("clean": see
 *     {@link LoginFailureRegistry}). The real guard at the gate has not typed the attacker's
 *     wrong passwords, so the guard still gets in; the attacker's own address keeps waiting;
 *   - a correct password (or an admin unlock) resets the counter and the wait.
 * Cost of the clean-client exemption: an attacker with many addresses gets one verified guess
 * per new address while the account is held back (on top of the per-IP limits). ADR-047 records
 * why that is accepted.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { LockoutPolicy } from './auth.constants.js';

/** Longest exponent used for the delay (2^30 s is far above any cap; avoids huge numbers). */
const MAX_EXPONENT = 30;

/**
 * Is the account's sign-in held back at `now`?
 *
 * @param lockedUntil - `users.locked_until` ("next try allowed at").
 * @param now         - Current time.
 * @returns True while the wait is in the future.
 */
export function isLocked(lockedUntil: Date | null, now: Date): boolean {
  return lockedUntil !== null && lockedUntil.getTime() > now.getTime();
}

/**
 * Seconds until the next try is allowed (the 429's `retryAfterSeconds`), at least 1.
 *
 * @param lockedUntil - End of the wait.
 * @param now         - Current time.
 * @returns Whole seconds, rounded up.
 */
export function delayRemainingSeconds(lockedUntil: Date, now: Date): number {
  return Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
}

/**
 * The wait that attempt number `attempt` (since the last success) imposes on the next try.
 *
 * @param attempt - This attempt's number (1-based, from `failed_login_count` after increment).
 * @param policy  - Free attempts and the cap.
 * @returns 0 below `maxAttempts`; then 1, 2, 4 … seconds, at most `maxDelayMinutes` × 60.
 */
export function backoffSeconds(attempt: number, policy: LockoutPolicy): number {
  if (attempt < policy.maxAttempts) return 0;
  const exponent = Math.min(attempt - policy.maxAttempts, MAX_EXPONENT);
  return Math.min(2 ** exponent, policy.maxDelayMinutes * 60);
}

/** Default cap on tracked (sign-in, client) pairs: a few MB at most. */
export const LOGIN_FAILURES_MAX_KEYS = 20_000;
/** How long a client stays "has tried this sign-in" without a success. */
export const LOGIN_FAILURES_TTL_MS = 24 * 60 * 60_000;

/**
 * Remembers which clients (IP addresses) have tried a sign-in without succeeding since, so the
 * growing delay can hold back only them (see the file header). In memory: one API process; a
 * restart forgets it, which only gives every client one more verified try.
 *
 * Bounded (2 GB server, an attacker chooses both the identifier and, behind a botnet, the IP):
 * at most `maxKeys` entries; when full, expired entries are swept and then the oldest are
 * evicted (an evicted client simply counts as clean again: one more verified try).
 * Keys never hold the plain email or mobile: {@link loginFailureKey} is an HMAC.
 */
export class LoginFailureRegistry {
  /** Key → expiry (ms). Map order = insertion order, refreshed on every touch. */
  private readonly entries = new Map<string, number>();

  /**
   * @param maxKeys - Most entries at once.
   * @param ttlMs   - Lifetime of an entry after its last attempt.
   */
  constructor(
    private readonly maxKeys = LOGIN_FAILURES_MAX_KEYS,
    private readonly ttlMs = LOGIN_FAILURES_TTL_MS,
  ) {}

  /** @returns Entries held now (for tests). */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Has this client NOT tried this sign-in (without success) recently?
   *
   * @param key   - {@link loginFailureKey}.
   * @param nowMs - Current time in ms.
   */
  isClean(key: string, nowMs: number): boolean {
    const expiry = this.entries.get(key);
    return expiry === undefined || expiry <= nowMs;
  }

  /**
   * Records an attempt BEFORE it is verified (synchronously, so a parallel burst from one client
   * sees it as no longer clean after the first request).
   *
   * @param key   - {@link loginFailureKey}.
   * @param nowMs - Current time in ms.
   */
  recordAttempt(key: string, nowMs: number): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxKeys) this.makeRoom(nowMs);
    this.entries.set(key, nowMs + this.ttlMs);
  }

  /**
   * Forgets a client after a successful sign-in.
   *
   * @param key - {@link loginFailureKey}.
   */
  clear(key: string): void {
    this.entries.delete(key);
  }

  private makeRoom(nowMs: number): void {
    for (const [k, expiry] of this.entries) if (expiry <= nowMs) this.entries.delete(k);
    // Still full: evict the oldest (first in insertion order) until one slot is free.
    for (const k of this.entries.keys()) {
      if (this.entries.size < this.maxKeys) break;
      this.entries.delete(k);
    }
  }
}

/**
 * Per-process HMAC key of the registry keys (random on every start, like the throttler's
 * account tracker): the plain identifier is never held in memory as a key.
 */
const KEY_SECRET = randomBytes(32);

/**
 * Registry key of one sign-in identifier from one client.
 *
 * @param identifier - Normalised email or mobile (as the login body carries it).
 * @param ip         - Client IP (`req.ip`; nginx sets it, the API trusts only loopback proxies).
 * @returns An opaque key.
 */
export function loginFailureKey(identifier: string, ip: string | null): string {
  const id = createHmac('sha256', KEY_SECRET).update(identifier).digest('hex');
  return `${id}|${ip ?? 'unknown'}`;
}

/**
 * The process-wide registry used by AuthService (to exempt clean clients from the delay) and by
 * the per-account login throttler (which skips clean clients, so others' wrong passwords never
 * rate-limit the real user either).
 */
export const LOGIN_FAILURES = new LoginFailureRegistry();
