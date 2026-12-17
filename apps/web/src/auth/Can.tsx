/**
 * @file auth/Can.tsx
 * @module web/auth
 *
 * `<Can>` hides UI the user may not use, and `<RequirePermission>` guards a whole route.
 * Both only improve the experience: the API checks every request again (CONVENTIONS §7).
 */
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { Permission } from '@entrygate/shared';
import { LazyForbiddenPage } from '@/components/LazyStatusPages';
import { PageSkeleton } from '@/components/PageSkeleton';
import { useAuth, useCan } from './authContext';

/** Props of {@link Can}. */
export interface CanProps {
  /** Permission code, or a list where any one is enough. */
  permission: Permission | readonly Permission[];
  /** Shown when the permission is missing; default nothing. */
  fallback?: ReactNode;
  children: ReactNode;
}

/**
 * Renders its children only if the user holds the permission.
 * Governing permission: the `permission` prop.
 */
export function Can({ permission, fallback = null, children }: CanProps) {
  return useCan(permission) ? <>{children}</> : <>{fallback}</>;
}

/** Props of {@link RequirePermission}. */
export interface RequirePermissionProps {
  /** Permission code, or a list where any one is enough. Omit to require only a login. */
  permission?: Permission | readonly Permission[];
  children: ReactNode;
}

/**
 * Route guard: skeleton while the session is restoring, redirect to `/login` (remembering where
 * the user wanted to go) when logged out, and the "no access" page when the permission is
 * missing.
 * Governing permission: the `permission` prop.
 */
export function RequirePermission({ permission, children }: RequirePermissionProps) {
  const { status } = useAuth();
  const location = useLocation();
  const allowed = useCan(permission ?? []); // [] = login only

  if (status === 'loading') return <PageSkeleton />;
  if (status === 'anonymous') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  if (!allowed) return <LazyForbiddenPage />;
  return <>{children}</>;
}
