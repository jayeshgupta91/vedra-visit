/**
 * @file api/auth.ts
 * @module web/api
 *
 * Typed calls for the step-1 auth contract (ROADMAP §3.1): login (one form: email or mobile number + password, ADR-041), logout and `/me`.
 * Request and response shapes come from `@entrygate/shared`, so the web app and the API cannot
 * drift. `refresh` lives in client.ts because the client itself needs it. The requests of login
 * and logout are in signInOut.ts, loaded on demand: the guard route's first download does not
 * need them.
 */
import type { AuthTokenResponse, AuthUser, LoginRequestInput } from '@entrygate/shared';
import { apiRequest, tokenStore } from './client';
import { isLogoutPending, setLogoutPending } from './pendingLogout';

const requests = () => import('./signInOut');

/**
 * `POST /auth/login`: email or mobile number + password (+ organisation after TENANT_REQUIRED). Stores the access token on success.
 *
 * @throws ApiRequestError INVALID_CREDENTIALS (401), TENANT_REQUIRED (409), LOGIN_DELAYED (429, growing delay), RATE_LIMITED (429).
 */
export async function login(body: LoginRequestInput): Promise<AuthTokenResponse> {
  return (await requests()).signIn(body);
}

/**
 * Sends a sign-out that is still waiting (made offline, or the server did not answer). Does
 * nothing when there is none, or when someone signed in since.
 *
 * @throws ApiRequestError when the server could not be told; the sign-out then keeps waiting.
 */
export async function completePendingLogout(): Promise<void> {
  if (isLogoutPending()) await (await requests()).sendPendingLogout();
}

/**
 * Signs out: stops this device's alerts, clears the refresh cookie server-side, then forgets the
 * token locally. When the server cannot be told, the sign-out is remembered and sent later.
 */
export async function logout(): Promise<void> {
  try {
    await (await requests()).signOut();
  } catch (error) {
    // Also when the module could not be loaded (offline without a service worker).
    setLogoutPending(true);
    tokenStore.clear();
    throw error;
  }
}

/** `GET /me`: the current user with effective permissions. */
export function fetchMe(signal?: AbortSignal): Promise<AuthUser> {
  return apiRequest<AuthUser>('/me', { validate: 'AuthUserSchema', signal });
}
