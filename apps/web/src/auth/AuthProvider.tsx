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
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthUser } from '@entrygate/shared';
import * as authApi from '@/api/auth';
import { onSessionLost, refreshSession } from '@/api/client';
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

  // Silent refresh on first load. The client shares one in-flight refresh, so React StrictMode's
  // double effect in dev does not rotate the token twice.
  useEffect(() => {
    let cancelled = false;
    refreshSession()
      .then((session) => {
        if (cancelled) return;
        setSessionUser(session.user);
        setStatus('authenticated');
      })
      .catch(() => {
        if (!cancelled) setStatus('anonymous');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const endSession = useCallback(() => {
    setSessionUser(null);
    setStatus('anonymous');
    queryClient.clear();
    void clearLocalData();
  }, [queryClient]);

  useEffect(() => onSessionLost(endSession), [endSession]);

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
        try {
          await authApi.logout();
        } finally {
          endSession();
        }
      },
    };
  }, [status, user, queryClient, endSession]);

  return <AuthContext value={value}>{children}</AuthContext>;
}
