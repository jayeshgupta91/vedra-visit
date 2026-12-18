/**
 * @file auth/AuthProvider.tsx
 * @module web/auth
 *
 * Owns the session. On load it silently restores the session with `POST /auth/refresh` (the
 * httpOnly `eg_refresh` cookie), so a reload does not log anyone out; the access token itself
 * stays in memory (api/client.ts). While logged in, `GET /me` keeps the permission list fresh
 * (refetched on window focus), so a role change takes effect without logging in again.
 *
 * Also reacts to "session lost" (refresh failed): clears every cached query and returns to the
 * anonymous state, which the route guards turn into a redirect to the login page.
 *
 * A connection failure at startup (offline, server unreachable) is NOT "logged out": the session
 * cookie may still be valid. Then the app shows a connection screen with a retry, instead of the
 * login form, and retries by itself when the browser reports the network is back.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthUser } from '@entrygate/shared';
import * as authApi from '@/api/auth';
import { isConnectionError, onSessionLost, refreshSession } from '@/api/client';
import { LazyConnectionProblemPage } from '@/components/LazyStatusPages';
import { clearLocalData } from '@/utils/clearLocalData';
import { AuthContext, type AuthContextValue, type AuthStatus } from './authContext';

/**
 * Provides `useAuth()` to the app. Place it inside the TanStack `QueryClientProvider`.
 *
 * @param props.children - The app.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [sessionUser, setSessionUser] = useState<AuthUser | null>(null);
  // True while the startup refresh failed because of the connection (not because of the session).
  const [unreachable, setUnreachable] = useState(false);
  // Bumped to run the startup refresh again (retry button, or the browser came back online).
  const [attempt, setAttempt] = useState(0);

  // Silent refresh on first load. The client shares one in-flight refresh, so React StrictMode's
  // double effect in dev does not rotate the token twice.
  useEffect(() => {
    let cancelled = false;
    refreshSession()
      .then((session) => {
        if (cancelled) return;
        setUnreachable(false);
        setSessionUser(session.user);
        setStatus('authenticated');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (isConnectionError(error)) {
          // Offline or server down: keep the session (the cookie is untouched) and show the
          // connection screen. Not "anonymous", which would show the login form.
          setUnreachable(true);
          return;
        }
        setStatus('anonymous');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // When the browser reports the network is back, try the startup check again by itself.
  useEffect(() => {
    if (!unreachable) return;
    const retry = () => setAttempt((n) => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unreachable]);

  const endSession = useCallback(
    (reason: 'logout' | 'expired') => {
      setSessionUser(null);
      setStatus('anonymous');
      queryClient.clear();
      // An expired session keeps the offline check-out queue (see clearLocalData); a logout wipes it.
      void clearLocalData({ keepCheckoutQueue: reason === 'expired' });
    },
    [queryClient],
  );

  useEffect(() => onSessionLost(() => endSession('expired')), [endSession]);

  const me = useQuery({
    queryKey: ['me', sessionUser?.id],
    queryFn: ({ signal }) => authApi.fetchMe(signal),
    enabled: status === 'authenticated',
    // The login response already carried the user, so no immediate refetch.
    initialData: sessionUser ?? undefined,
    staleTime: 60_000,
  });
  const user = status === 'authenticated' ? (me.data ?? sessionUser) : null;

  const value = useMemo<AuthContextValue>(() => {
    const begin = (next: AuthUser) => {
      queryClient.clear();
      setSessionUser(next);
      setStatus('authenticated');
      return next;
    };
    return {
      status,
      user,
      login: async (body) => begin((await authApi.login(body)).user),
      pinLogin: async (body) => begin((await authApi.pinLogin(body)).user),
      logout: async () => {
        // Stop this device's alerts for the signed-out user (best effort, at most 3 s, while the
        // token is still valid); a failure never blocks the logout.
        await Promise.race([
          import('@/features/push/unsubscribeOnLogout').then((m) => m.unsubscribeThisDevice()),
          new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        ]).catch(() => undefined);
        try {
          await authApi.logout();
        } finally {
          endSession('logout');
        }
      },
    };
  }, [status, user, queryClient, endSession]);

  // Routes are not rendered until the session is known, so no screen can act on a stale session.
  if (unreachable) {
    return <LazyConnectionProblemPage onRetry={() => setAttempt((n) => n + 1)} />;
  }

  return <AuthContext value={value}>{children}</AuthContext>;
}
