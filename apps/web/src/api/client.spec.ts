/**
 * @file api/client.spec.ts
 * @module web/api
 *
 * The API client: a 401 triggers exactly one shared refresh and one retry; a failed refresh ends
 * the session; the token is never persisted; a tab never goes on as another user.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiRequest,
  onSessionLost,
  sessionOwner,
  setFetchImplementation,
  tokenStore,
} from './client';

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'T',
  role: { code: 'ADMIN', name: 'Admin' },
  permissions: [],
  tenant: { id: '00000000-0000-4000-8000-0000000000a1', name: 'D', slug: 'demo' },
  sites: [],
};

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const unauth = () =>
  new Response(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'no' }), { status: 401 });

afterEach(() => {
  setFetchImplementation(null);
  tokenStore.clear();
});

describe('apiRequest', () => {
  it('refreshes once for several parallel 401s, then retries each call', async () => {
    tokenStore.set('old');
    let refreshCalls = 0;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('Authorization');
      if (url.endsWith('/auth/refresh')) {
        refreshCalls++;
        return Promise.resolve(ok({ accessToken: 'new', expiresIn: 900, user }));
      }
      return Promise.resolve(auth === 'Bearer new' ? ok({ hello: 'world' }) : unauth());
    });
    setFetchImplementation(fetchMock);

    const results = await Promise.all([apiRequest('/a'), apiRequest('/b'), apiRequest('/c')]);

    expect(results).toEqual([{ hello: 'world' }, { hello: 'world' }, { hello: 'world' }]);
    expect(refreshCalls).toBe(1);
    expect(tokenStore.get()).toBe('new');
  });

  it('notifies subscribers and throws when the refresh is rejected', async () => {
    tokenStore.set('old');
    setFetchImplementation(() => Promise.resolve(unauth()));
    const lost = vi.fn();
    const off = onSessionLost(lost);

    await expect(apiRequest('/me')).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });

    expect(lost).toHaveBeenCalledOnce();
    expect(tokenStore.get()).toBeNull();
    off();
  });

  it('does not end the session when the refresh fails only because of the network', async () => {
    tokenStore.set('old');
    setFetchImplementation((url) =>
      url.endsWith('/auth/refresh')
        ? Promise.reject(new TypeError('offline'))
        : Promise.resolve(unauth()),
    );
    const lost = vi.fn();
    const off = onSessionLost(lost);

    await expect(apiRequest('/me')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    expect(lost).not.toHaveBeenCalled();
    expect(tokenStore.get()).toBe('old'); // a network error says nothing about the session
    off();
  });

  it('maps a transport failure to NETWORK_ERROR', async () => {
    setFetchImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(apiRequest('/health', { auth: false })).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });

  it('keeps the access token out of web storage', async () => {
    setFetchImplementation(() =>
      Promise.resolve(ok({ accessToken: 'secret-token', expiresIn: 900, user })),
    );
    const { login } = await import('./auth');
    await login({ login: 'a@b.co', password: 'x' });
    expect(tokenStore.get()).toBe('secret-token');
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret-token');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('secret-token');
  });
});

describe('another user signed in from a different tab', () => {
  it('does not repeat the request as that user, and says so', async () => {
    tokenStore.set('old');
    sessionOwner.id = user.id;
    const other = { ...user, id: '00000000-0000-4000-8000-000000000002' };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('/auth/refresh')
          ? ok({ accessToken: 'theirs', expiresIn: 900, user: other })
          : unauth(),
      ),
    );
    setFetchImplementation(fetchMock);
    const changed = vi.spyOn(sessionOwner, 'changed').mockImplementation(() => undefined);
    const lost = vi.fn();
    const offLost = onSessionLost(lost);

    await expect(apiRequest('/approvals')).rejects.toMatchObject({ status: 401 });

    expect(changed).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
    expect(tokenStore.get()).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/approvals'))).toHaveLength(1);
    changed.mockRestore();
    offLost();
    sessionOwner.id = null;
  });
});
