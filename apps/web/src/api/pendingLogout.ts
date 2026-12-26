/**
 * @file api/pendingLogout.ts
 * @module web/api
 *
 * A sign-out the server has not heard yet. Logging out while offline cannot clear the httpOnly
 * refresh cookie, so without this the next start would silently sign the person in again. The
 * device remembers a flag (no personal data): while it is set the session is not restored
 * (client.ts), the sign-out is sent when the server is reachable (auth.ts), and a new sign-in
 * cancels it.
 */

const KEY = 'eg.logoutPending';

// Only used when storage is blocked (private mode): the flag then lasts as long as the page.
let inMemory = false;

/** Is a sign-out still waiting to reach the server? */
export function isLogoutPending(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return inMemory;
  }
}

/**
 * Remembers or forgets that a sign-out is waiting.
 *
 * @param pending - True when signing out, false once the server answered or someone signed in.
 */
export function setLogoutPending(pending: boolean): void {
  inMemory = pending;
  try {
    localStorage.setItem(KEY, pending ? '1' : '');
  } catch {
    // Storage blocked: the in-memory flag stands in.
  }
}
