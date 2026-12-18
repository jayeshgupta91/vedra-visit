/**
 * @file config/ConfigSync.spec.tsx
 * @module web/config
 *
 * The snapshot client: loads `/config/snapshot` once signed in and stores it, sends the stored
 * ETag as `If-None-Match` on the next load (a 304 keeps what is held), never reuses an ETag
 * issued to another user, and keeps working (silently) when the request fails.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigSnapshot } from '@entrygate/shared';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { MOCK_IDS, userOf } from '@/test/renderWithUser';
import { AuthContext, type AuthContextValue } from '@/auth/authContext';
import { ConfigSync } from './ConfigSync';
import { clearSnapshot, getSnapshotState, setSnapshotState } from './snapshotStore';

const snapshot: ConfigSnapshot = {
  version: 7,
  scope: { siteId: null, gateId: null, roleCode: 'ADMIN' },
  values: { 'approval.callHostAfterSeconds': 20 },
  visitorTypeValues: {},
  labels: {},
  lookups: [],
};

function authValue(id: string): AuthContextValue {
  return {
    status: 'authenticated',
    user: userOf('ADMIN', id),
    login: () => Promise.reject(new Error('unused')),
    pinLogin: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
  };
}

function mount(id: string) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthContext value={authValue(id)}>
        <ConfigSync />
      </AuthContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clearSnapshot();
  tokenStore.set('test-token');
});
afterEach(() => {
  tokenStore.clear();
  setFetchImplementation(null);
  clearSnapshot();
});

describe('ConfigSync', () => {
  it('stores the snapshot and its ETag', async () => {
    setFetchImplementation(
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: '"v7"' },
          }),
        ),
      ),
    );
    mount(MOCK_IDS.admin);
    await waitFor(() => expect(getSnapshotState().snapshot?.version).toBe(7));
    expect(getSnapshotState().etag).toBe('"v7"');
    expect(getSnapshotState().userId).toBe(MOCK_IDS.admin);
  });

  it('sends If-None-Match and keeps the held snapshot on 304', async () => {
    setSnapshotState({ snapshot, etag: '"v7"', userId: MOCK_IDS.admin, gateId: null });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 304 })));
    setFetchImplementation(fetchMock);
    mount(MOCK_IDS.admin);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get('If-None-Match')).toBe('"v7"');
    expect(getSnapshotState().snapshot?.version).toBe(7);
  });

  it('does not reuse an ETag that was issued to another user', async () => {
    setSnapshotState({ snapshot, etag: '"v7"', userId: MOCK_IDS.guard, gateId: null });
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ...snapshot, version: 8 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"v8"' },
        }),
      ),
    );
    setFetchImplementation(fetchMock);
    mount(MOCK_IDS.admin);
    await waitFor(() => expect(getSnapshotState().snapshot?.version).toBe(8));
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).has('If-None-Match')).toBe(false);
  });

  it('fails silently and keeps the last snapshot', async () => {
    setSnapshotState({ snapshot, etag: '"v7"', userId: MOCK_IDS.admin, gateId: null });
    const fetchMock = vi.fn(() => Promise.reject(new TypeError('offline')));
    setFetchImplementation(fetchMock);
    mount(MOCK_IDS.admin);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(getSnapshotState().snapshot?.version).toBe(7);
  });
});
