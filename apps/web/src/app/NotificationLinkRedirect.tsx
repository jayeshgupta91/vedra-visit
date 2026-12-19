/**
 * @file app/NotificationLinkRedirect.tsx
 * @module web/app
 *
 * Area-neutral links from notifications. The server builds a notification's link without
 * knowing which screen the reader uses (apps/api notifications/push-payload.ts): `/visits/:id`
 * for a visit event and `/notifications` otherwise. Neither is a page, so opening one from the
 * bell or a push showed "Page not found". These routes send the reader to the right screen:
 *   /visits/:visitId  → the host's "My visitors" for anyone who receives visitors, else the
 *                       guard's visit status for a guard, else Today's log (visit.view), else
 *                       the user's home screen
 *   /notifications    → the user's home screen (the bell lives in every header)
 */
import { Navigate, useParams } from 'react-router';
import { hasPermission, useAuth } from '@/auth/authContext';
import { areasFor, homePathFor, landingPathFor } from '@/auth/roles';
import type { AuthUser } from '@entrygate/shared';
import { PageSkeleton } from '@/components/PageSkeleton';

/**
 * Where a visit link from a notification should open for this user. Pure, so it is unit-tested.
 *
 * @param user - The signed-in user.
 * @param visitId - The visit the notification is about, if any.
 */
export function notificationTarget(user: AuthUser, visitId: string | undefined): string {
  if (!visitId) return homePathFor(user);
  // Someone who receives visitors (a host, or a director who is also a host) is told about THEIR
  // visitor: "My visitors" is the right screen. The guard's visit status page is a full-screen
  // result ("Visit rejected" / badge) meant for the guard who just checked the person in; opening
  // it from a notification about an older visit was confusing.
  if (areasFor(user).includes('host')) return '/host';
  if (landingPathFor(user).startsWith('/guard') && hasPermission(user, 'visit.checkin')) {
    return `/guard/visit/${encodeURIComponent(visitId)}`;
  }
  if (hasPermission(user, 'visit.view')) return '/guard/log';
  return homePathFor(user);
}

/** Route element of `/visits/:visitId` and `/notifications`. */
export function NotificationLinkRedirect() {
  const { status, user } = useAuth();
  const { visitId } = useParams();
  if (status === 'loading') return <PageSkeleton />;
  if (status === 'anonymous' || !user) return <Navigate to="/login" replace />;
  return <Navigate to={notificationTarget(user, visitId)} replace />;
}
