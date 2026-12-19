/**
 * @file auth.constants.ts
 * @module auth
 *
 * Fixed parameters of authentication (SYSTEM_DESIGN §10). The per-tenant ones moved to the
 * Config Core registry (ADR-032): `auth.lockout.maxAttempts`, `auth.lockout.minutes`,
 * `auth.sessionDays` (resolved by AuthService). The constants below are their defaults (the
 * registry mirrors them) or deliberately not configurable: AUTH_LIMITS run before the
 * tenant is known (per client IP or login identifier), so they cannot be tenant settings.
 */
import argon2 from 'argon2';

/** Lifetime of a JWT access token (ROADMAP §3.1: 15 minutes). Also the `expiresIn` returned. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Default lifetime of a refresh token in days (registry `auth.sessionDays` default). Sliding:
 * each rotation issues a token valid this long again.
 */
export const REFRESH_TOKEN_TTL_DAYS = 7;

/**
 * Grace window for presenting an already rotated refresh token again (ADR-019). Inside it, a
 * token whose successor has not been used yet gets that same successor back (lost response on
 * flaky Wi-Fi, two tabs refreshing at once); outside it, or once the successor was used, it is
 * reuse and the session is revoked. Short on purpose: it is the only time a stolen copy of a
 * just-rotated token is not detected immediately.
 */
export const REFRESH_REUSE_GRACE_SECONDS = 30;

/**
 * Default lockout after repeated wrong passwords (§10: "lockout after 5 tries"); the registry
 * keys `auth.lockout.*` use these values as their defaults.
 */
export const LOCKOUT_POLICY: LockoutPolicy = { maxAttempts: 5, lockMinutes: 15 };

/** Shape of {@link LOCKOUT_POLICY}. */
export interface LockoutPolicy {
  /** Consecutive failures that lock the account. */
  maxAttempts: number;
  /** How long the account stays locked. */
  lockMinutes: number;
}

/** Names of the auth route throttlers (auth-throttlers.ts). */
export type AuthThrottlerName = 'login' | 'loginAccount' | 'refresh' | 'logout';

/**
 * Rate limits of the auth routes, requests per minute (SECURITY_PLAN A5, ADR-045):
 *   - `login` per client IP: slows password spraying across accounts from one address, and stays
 *     above a gate's devices signing in together at shift change;
 *   - `loginAccount` per login identifier (any IP): slows a spray against one account spread
 *     over many addresses. Above the lockout threshold (5 failures) on purpose: the lockout
 *     protects the account, this protects the server; 10 also leaves room for a shared device
 *     whose users sign in one after another;
 *   - `refresh` per client IP: every open app refreshes every 15 minutes, and a whole office can
 *     share one NAT address;
 *   - `logout` per client IP.
 * Fixed in code (not tenant config): they run before the tenant is known.
 */
export const AUTH_LIMITS: Readonly<Record<AuthThrottlerName, number>> = {
  login: 10,
  loginAccount: 10,
  refresh: 120,
  logout: 30,
};

/** JWT `iss` claim. */
export const JWT_ISSUER = 'entrygate';
/** JWT `aud` claim (tokens are only valid for this API). */
export const JWT_AUDIENCE = 'entrygate-api';

/**
 * argon2id parameters for new hashes (OWASP minimum: 19 MiB, 2 iterations, 1 lane), the same
 * as the seed. Stored hashes embed their own parameters, so raising these later still verifies
 * old hashes.
 */
export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Login method, recorded in audit `meta.method` (not in the action name, see enums.ts). Only
 * PASSWORD since ADR-041; older audit rows also hold `PIN`.
 */
export type LoginMethod = 'PASSWORD';
