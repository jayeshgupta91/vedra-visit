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
 * login form; that screen retries by itself (StatusPages). A server error at startup (502/503
 * while the API restarts) is treated the same way.
 *
 * A sign-out made offline is sent at the next start or when the network returns
 * (api/pendingLogout.ts). When the shared cookie passes to another user (a sign-in in another
 * tab), the tab reloads and shows that user.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthUser } from '@entrygate/shared';
import * as authApi from '@/api/auth';
import {
  type ApiRequestError,
  isConnectionError,
  onSessionLost,
  refreshSession,
  sessionOwner,
} from '@/api/client';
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
    // A sign-out the server never heard is sent first (it retries by itself, signInOut.ts).
    void authApi.completePendingLogout().catch(() => undefined);
    refreshSession()
      .then((session) => {
        if (cancelled) return;
        setUnreachable(false);
        sessionOwner.id = session.user.id;
        setSessionUser(session.user);
        setStatus('authenticated');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (isConnectionError(error) || (error as ApiRequestError).status >= 500) {
          // Offline or server down: keep the session (the cookie is untouched) and show the
          // connection screen. Not "anonymous", which would show the login form.
          setUnreachable(true);
          return;
        }
        // The server answered: leave the connection screen, or it would hide the login form.
        setUnreachable(false);
        setStatus('anonymous');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const endSession = useCallback(
    (reason: 'logout' | 'expired') => {
      sessionOwner.id = null;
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
      sessionOwner.id = next.id;
      queryClient.clear();
      setSessionUser(next);
      setStatus('authenticated');
      return next;
    };
    return {
      status,
      user,
      login: async (body) => begin((await authApi.login(body)).user),
      logout: async () => {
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
