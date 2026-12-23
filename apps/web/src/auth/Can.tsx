/**
 * @file auth/Can.tsx
 * @module web/auth
 *
 * `<Can>` hides UI the user may not use, `<RequirePermission>` guards a whole route, and
 * `<RequireArea>` sends a user away from an area whose screens they cannot use (auth/roles.ts).
 * Both only improve the experience: the API checks every request again (CONVENTIONS §7).
 */
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { Permission } from '@entrygate/shared';
import { LazyForbiddenPage } from '@/components/LazyStatusPages';
import { PageSkeleton } from '@/components/PageSkeleton';
import { useAuth, useCan } from './authContext';
import { canOpenArea, homePathFor, type RoleArea } from './roles';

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

/** Props of {@link RequireArea}. */
export interface RequireAreaProps {
  /** The area of the routes below. */
  area: RoleArea;
  children: ReactNode;
}

/**
 * Second step of an area's route guard, inside `<RequirePermission>` (logged in, holds an area
 * permission): when the area is still not usable for this user (`canOpenArea`: e.g. the host
 * screens for an admin who does not receive visitors, or the gate for a HOST-role login), a
 * direct link or bookmark goes to the user's home screen instead of an empty or failing page.
 * Governing permission: the area's permissions plus the rule in `canOpenArea`.
 */
export function RequireArea({ area, children }: RequireAreaProps) {
  const { user } = useAuth();
  if (user && !canOpenArea(user, area)) return <Navigate to={homePathFor(user)} replace />;
  return <>{children}</>;
}
