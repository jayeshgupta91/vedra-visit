/**
 * @file api/auth.ts
 * @module web/api
 *
 * Typed calls for the step-1 auth contract (ROADMAP §3.1): login (one form: email or mobile number + password, ADR-041), logout and `/me`.
 * Request and response shapes come from `@entrygate/shared`, so the web app and the API cannot
 * drift. `refresh` lives in client.ts because the client itself needs it.
 */
import type { AuthTokenResponse, AuthUser, LoginRequestInput } from '@entrygate/shared';
import { apiRequest, refreshCoordinator, tokenStore } from './client';

/**
 * `POST /auth/login`: email or mobile number + password (+ organisation after TENANT_REQUIRED). Stores the access token on success.
 *
 * @throws ApiRequestError INVALID_CREDENTIALS (401), TENANT_REQUIRED (409), LOGIN_DELAYED (429, growing delay), RATE_LIMITED (429).
 */
export async function login(body: LoginRequestInput): Promise<AuthTokenResponse> {
  const session = await apiRequest<AuthTokenResponse>('/auth/login', {
    method: 'POST',
    body,
    auth: false,
    validate: 'AuthTokenResponseSchema',
  });
  tokenStore.set(session.accessToken);
  // A different session now: other tabs must not reuse an older shared refresh result.
  refreshCoordinator.invalidate();
  return session;
}

/** `POST /auth/logout`: clears the refresh cookie server-side, then forgets the token locally. */
export async function logout(): Promise<void> {
  try {
    await apiRequest('/auth/logout', { method: 'POST', auth: false });
  } finally {
    // Even if the call failed (offline), this device must forget the session.
    tokenStore.clear();
    refreshCoordinator.invalidate();
  }
}

/** `GET /me`: the current user with effective permissions. */
export function fetchMe(signal?: AbortSignal): Promise<AuthUser> {
  return apiRequest<AuthUser>('/me', { validate: 'AuthUserSchema', signal });
}
