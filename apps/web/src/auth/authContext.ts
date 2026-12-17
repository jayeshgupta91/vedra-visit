/**
 * @file auth/authContext.ts
 * @module web/auth
 *
 * The auth context object, its value type and the `useAuth` / `useCan` hooks. The provider
 * component is in `AuthProvider.tsx`.
 */
import { createContext, useContext } from 'react';
import type { AuthUser, LoginRequest, Permission, PinLoginRequest } from '@entrygate/shared';

/** `loading` = the silent refresh on page load is still running. */
export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

/** What `useAuth()` returns. */
export interface AuthContextValue {
  /** Session state; screens show a skeleton while `loading`, never a flash of the login page. */
  status: AuthStatus;
  /** The logged-in user, or null. */
  user: AuthUser | null;
  /** Staff login (email + password). Resolves with the user; rejects with ApiRequestError. */
  login: (body: LoginRequest) => Promise<AuthUser>;
  /** Employee PIN login. Resolves with the user; rejects with ApiRequestError. */
  pinLogin: (body: PinLoginRequest) => Promise<AuthUser>;
  /** Logs out on this device and clears cached data. */
  logout: () => Promise<void>;
}

/** The auth context. Use `useAuth()` instead of reading it directly. */
export const AuthContext = createContext<AuthContextValue | null>(null);

/** The auth state and actions. Must be used inside `<AuthProvider>`. */
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}

/**
 * Does the current user hold this permission? Only hides UI: the API re-checks every call
 * (SYSTEM_DESIGN §10).
 *
 * @param permission - One code, or a list where holding any one is enough.
 */
export function useCan(permission: Permission | readonly Permission[]): boolean {
  const { user } = useAuth();
  return hasPermission(user, permission);
}

/**
 * Pure permission check, shared by the hook, `<Can>` and the route guard.
 * An empty list means "no specific permission needed" (any logged-in user passes).
 */
export function hasPermission(
  user: AuthUser | null,
  permission: Permission | readonly Permission[],
): boolean {
  if (!user) return false;
  const wanted = typeof permission === 'string' ? [permission] : permission;
  if (wanted.length === 0) return true;
  return wanted.some((p) => user.permissions.includes(p));
}
