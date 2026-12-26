/**
 * @file api/signInOut.ts
 * @module web/api
 *
 * The login and logout requests behind api/auth.ts (loaded on demand). A sign-out can be sent
 * late (api/pendingLogout.ts), so the two are kept from overlapping: the sign-out's answer clears
 * the refresh cookie and must never clear the cookie of a sign-in made after it.
 */
import type { AuthTokenResponse, LoginRequestInput } from '@entrygate/shared';
import { ApiRequestError, apiRequest, refreshCoordinator, tokenStore } from './client';
import { isLogoutPending, setLogoutPending } from './pendingLogout';

let sending: Promise<unknown> = Promise.resolve();

/**
 * Runs `task` while no other sign-out or waiting sign-in runs: across tabs with Web Locks, else
 * (plain http) after this tab's sign-out.
 */
async function locked<T>(task: () => Promise<T>): Promise<T> {
  const locks = (navigator as Partial<Navigator>).locks;
  if (locks) return locks.request('eg-session', task);
  await sending.catch(() => undefined);
  return task();
}

/** `POST /auth/login`; see `login` in api/auth.ts. */
export function signIn(body: LoginRequestInput): Promise<AuthTokenResponse> {
  const send = async () => {
    const session = await apiRequest<AuthTokenResponse>('/auth/login', {
      method: 'POST',
      body,
      auth: false,
      validate: 'AuthTokenResponseSchema',
    });
    // This session replaces the signed-out one: its sign-out must never be sent now.
    setLogoutPending(false);
    tokenStore.set(session.accessToken);
    // A different session now: other tabs must not reuse an older shared refresh result.
    refreshCoordinator.invalidate();
    return session;
  };
  return isLogoutPending() ? locked(send) : send();
}

/** The `online` listener; one reference, so it is registered at most once at a time. */
function retry(): void {
  void sendPendingLogout().catch(() => undefined);
}

/**
 * Sends `POST /auth/logout` if a sign-out is still waiting.
 *
 * @throws ApiRequestError when the server could not be told; the sign-out then keeps waiting and
 *   is sent again when the browser reports the network is back.
 */
export async function sendPendingLogout(): Promise<void> {
  const sent = locked(async () => {
    // Read again inside the lock: a sign-in may have cancelled it.
    if (!isLogoutPending()) return;
    try {
      await apiRequest('/auth/logout', { method: 'POST', auth: false });
    } catch (error) {
      // Not delivered (offline, server down or busy): try again later. Any other answer is final.
      const status = error instanceof ApiRequestError ? error.status : 0;
      if (status < 400 || status >= 500 || status === 429) {
        window.addEventListener('online', retry, { once: true });
        throw error;
      }
    }
    setLogoutPending(false);
  });
  sending = sent;
  await sent;
}

/** How long a sign-out waits for this device's alerts to be switched off. */
const UNSUBSCRIBE_WAIT_MS = 3000;

/** Signs out; see `logout` in api/auth.ts. */
export async function signOut(): Promise<void> {
  // Stop this device's alerts for the signed-out user (best effort, while the token is still
  // valid); a failure never blocks the logout.
  await Promise.race([
    import('@/features/push/unsubscribeOnLogout').then((m) => m.unsubscribeThisDevice()),
    new Promise<void>((resolve) => setTimeout(resolve, UNSUBSCRIBE_WAIT_MS)),
  ]).catch(() => undefined);
  setLogoutPending(true);
  try {
    await sendPendingLogout();
  } finally {
    // Even if the call failed (offline), this device must forget the session.
    tokenStore.clear();
    refreshCoordinator.invalidate();
  }
}
