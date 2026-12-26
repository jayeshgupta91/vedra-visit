/**
 * @file auth/AuthProvider.spec.tsx
 * @module web/auth
 *
 * Starting the app: a restarting API (502/503) is not "signed out", and a sign-out made offline
 * is sent instead of signing the person in again.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { isLogoutPending, setLogoutPending } from '@/api/pendingLogout';
import { createQueryClient } from '@/api/queryClient';
import { AuthProvider } from './AuthProvider';
import { useAuth } from './authContext';

const session = {
  accessToken: 'token',
  expiresIn: 900,
  user: {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Guard One',
    role: { code: 'GUARD', name: 'Guard' },
    permissions: [],
    tenant: { id: '00000000-0000-4000-8000-0000000000a1', name: 'D', slug: 'demo' },
    sites: [],
  },
};

afterEach(() => {
  setFetchImplementation(null);
  tokenStore.clear();
});

function Who() {
  const { status } = useAuth();
  return <output data-testid="status">{status}</output>;
}

function start() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <Who />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe('AuthProvider startup', () => {
  it('shows the connection screen for a 502, then signs in on retry', async () => {
    let up = false;
    setFetchImplementation(() =>
      Promise.resolve(
        up
          ? new Response(JSON.stringify(session), { status: 200 })
          : new Response('<html>Bad gateway</html>', { status: 502 }),
      ),
    );
    start();

    const retry = await screen.findByRole('button', { name: /Try again|Retry/ });
    expect(screen.queryByTestId('status')).not.toBeInTheDocument();
    up = true;
    await userEvent.click(retry);

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
  });

  it('tries again by itself when the network returns', async () => {
    let up = false;
    setFetchImplementation(() =>
      up
        ? Promise.resolve(new Response(JSON.stringify(session), { status: 200 }))
        : Promise.reject(new TypeError('down')),
    );
    start();
    await screen.findByRole('button', { name: /Try again|Retry/ });

    up = true;
    window.dispatchEvent(new Event('online'));

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
  });

  it('shows the login form when the server is back and there is no session', async () => {
    let up = false;
    setFetchImplementation(() => Promise.resolve(new Response('{}', { status: up ? 401 : 502 })));
    start();
    const retry = await screen.findByRole('button', { name: /Try again|Retry/ });
    up = true;
    await userEvent.click(retry);

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('anonymous'));
  });

  it('sends a waiting sign-out and does not restore the session', async () => {
    setLogoutPending(true);
    // Like the real server: once signed out, the refresh cookie is gone.
    let cookie = true;
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith('/auth/logout')) {
        cookie = false;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        cookie
          ? new Response(JSON.stringify(session), { status: 200 })
          : new Response(JSON.stringify({ code: 'UNAUTHENTICATED' }), { status: 401 }),
      );
    });
    setFetchImplementation(fetchMock);
    start();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('anonymous'));
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/v1/auth/logout');
    expect(isLogoutPending()).toBe(false);
  });
});
