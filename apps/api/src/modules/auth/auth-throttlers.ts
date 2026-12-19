/**
 * @file auth-throttlers.ts
 * @module auth
 *
 * The named rate limits of the auth routes (SECURITY_PLAN A5, ADR-045), applied by
 * AuthThrottlerGuard. One shared 20/min limit used to cover login, refresh and logout, so an
 * office behind one NAT address that refreshes every 15 minutes could hit 429, while a password
 * spray spread over many IPs was not limited per account at all. Now:
 *   - `login`        per client IP, login only            (AUTH_LIMITS.login)
 *   - `loginAccount` per login identifier, login only     (AUTH_LIMITS.loginAccount); the tracker
 *                    is an HMAC of the normalised email or mobile under a per-process random key,
 *                    so the plain identifier is never held as a key or logged. A client (IP)
 *                    that has not tried this identifier without success since is not counted
 *                    (A6, ADR-047: LOGIN_FAILURES), so nobody can rate-limit the real user away
 *   - `refresh`      per client IP, refresh only          (AUTH_LIMITS.refresh)
 *   - `logout`       per client IP, logout only           (AUTH_LIMITS.logout)
 * The storage is bounded (BoundedThrottlerStorage), because the account tracker is a value the
 * caller chooses.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerModuleOptions, ThrottlerOptions } from '@nestjs/throttler';
import { isEmailLogin, normalizeLoginMobile } from '@entrygate/shared';
import type { Request } from 'express';
import { BoundedThrottlerStorage } from '../../common/rate-limit/bounded-throttler-storage.js';
import { AUTH_LIMITS, type AuthThrottlerName } from './auth.constants.js';
import { LOGIN_FAILURES, loginFailureKey } from './lockout.js';

/** Window of every auth throttler. */
const TTL_MS = 60_000;

/**
 * Per-process HMAC key of the account tracker. Random on every start: the keys only need to be
 * stable for one 60-second window, and a restart simply starts new windows.
 */
const ACCOUNT_KEY = randomBytes(32);

/** Which handler each throttler applies to. */
const HANDLER_OF: Record<AuthThrottlerName, string> = {
  login: 'login',
  loginAccount: 'login',
  refresh: 'refresh',
  logout: 'logout',
};

/**
 * The normalised login identifier of a request body (not validated yet: guards run before pipes).
 *
 * @param req - Express request.
 * @returns Lower-case email, normalised mobile, or null when the body has none.
 */
export function loginIdentifier(req: Request): string | null {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null) return null;
  // `login` (email or mobile, ADR-041); `email` is the older body still sent by cached apps.
  const raw = (body as Record<string, unknown>).login ?? (body as Record<string, unknown>).email;
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 320) return null;
  return isEmailLogin(value) ? value : (normalizeLoginMobile(value) ?? value);
}

/** Tracker of the `loginAccount` throttler: an HMAC, never the identifier itself. */
function accountTracker(req: Record<string, unknown>): string {
  const id = loginIdentifier(req as unknown as Request) ?? '';
  return `acct:${createHmac('sha256', ACCOUNT_KEY).update(id).digest('hex')}`;
}

/**
 * Builds the auth throttler options (used by AuthModule and by the integration tests).
 *
 * @param limits - Per-throttler limits per minute (default AUTH_LIMITS).
 * @returns Module options with the bounded storage.
 */
export function authThrottlerOptions(
  limits: Record<AuthThrottlerName, number> = AUTH_LIMITS,
): ThrottlerModuleOptions {
  const throttlers: ThrottlerOptions[] = (Object.keys(HANDLER_OF) as AuthThrottlerName[]).map(
    (name) => ({
      name,
      ttl: TTL_MS,
      limit: limits[name],
      skipIf: (context: ExecutionContext) => {
        if (context.getHandler().name !== HANDLER_OF[name]) return true;
        if (name !== 'loginAccount') return false;
        const req = context.switchToHttp().getRequest<Request>();
        // No identifier in the body: nothing to count per account (the IP limit still applies,
        // and the body is refused by validation anyway).
        const id = loginIdentifier(req);
        if (!id) return true;
        // A6: a client that has not tried this sign-in without success is not counted, so
        // wrong passwords from elsewhere never block the real user (the IP limit still applies).
        return LOGIN_FAILURES.isClean(loginFailureKey(id, req.ip ?? null), Date.now());
      },
      ...(name === 'loginAccount' ? { getTracker: accountTracker } : {}),
    }),
  );
  return { throttlers, storage: new BoundedThrottlerStorage() };
}
