/**
 * @file api/auth.spec.ts
 * @module web/api
 *
 * Signing out while the server cannot be reached: the device remembers it, does not restore the
 * session, sends the sign-out later, and never ends a session somebody started since.
 * Runs in jsdom: the retry listens for `online` on the window.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { completePendingLogout, login, logout } from './auth';
import { refreshSession, setFetchImplementation, tokenStore } from './client';
import { isLogoutPending } from './pendingLogout';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'T',
  role: { code: 'GUARD', name: 'Guard' },
  permissions: [],
  tenant: { id: '00000000-0000-4000-8000-0000000000a1', name: 'D', slug: 'demo' },
  sites: [],
};
const session = { accessToken: 'token', expiresIn: 900, user };

/** A server that records the paths asked for; `down` makes every call fail in transport. */
function server() {
  const state = { down: false, calls: [] as string[] };
  setFetchImplementation((url) => {
    if (state.down) return Promise.reject(new TypeError('down'));
    state.calls.push(url.replace('/api/v1', ''));
    return Promise.resolve(
      url.endsWith('/auth/logout')
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(session), { status: 200 }),
    );
  });
  return state;
}

/** Signs out while the server is unreachable. */
async function signOutOffline(api: ReturnType<typeof server>) {
  tokenStore.set('token');
  api.down = true;
  await expect(logout()).rejects.toMatchObject({ status: 0 });
  api.down = false;
}

afterEach(() => {
  setFetchImplementation(null);
  tokenStore.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('sign-out while offline', () => {
  it('does not restore the session and sends the sign-out later', async () => {
    const api = server();
    await signOutOffline(api);
    expect(tokenStore.get()).toBeNull();

    await expect(refreshSession()).rejects.toMatchObject({ status: 401 });
    expect(api.calls).toEqual([]);

    await completePendingLogout();
    expect(api.calls).toEqual(['/auth/logout']);
    expect(isLogoutPending()).toBe(false);
  });

  it('keeps waiting while the server cannot be reached', async () => {
    const api = server();
    await signOutOffline(api);
    api.down = true;

    await expect(completePendingLogout()).rejects.toMatchObject({ status: 0 });
    expect(isLogoutPending()).toBe(true);
  });

  it('sends the sign-out when the network returns', async () => {
    const api = server();
    await signOutOffline(api);

    window.dispatchEvent(new Event('online'));

    await vi.waitFor(() => expect(isLogoutPending()).toBe(false));
    expect(api.calls).toEqual(['/auth/logout']);
  });

  it('is cancelled by a new sign-in', async () => {
    const api = server();
    await signOutOffline(api);

    await login({ login: 'guard@demo.in', password: 'secret-password' });
    await completePendingLogout();

    expect(api.calls).toEqual(['/auth/login']);
  });

  it('a normal sign-out leaves nothing waiting', async () => {
    const api = server();
    tokenStore.set('token');

    await logout();

    expect(api.calls).toEqual(['/auth/logout']);
    expect(isLogoutPending()).toBe(false);
  });
});
