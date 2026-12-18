/**
 * @file app/NotificationLinkRedirect.tsx
 * @module web/app
 *
 * Area-neutral links from notifications. The server builds a notification's link without
 * knowing which screen the reader uses (apps/api notifications/push-payload.ts): `/visits/:id`
 * for a visit event and `/notifications` otherwise. Neither is a page, so opening one from the
 * bell or a push showed "Page not found". These routes send the reader to the right screen:
 *   /visits/:visitId  → guard visit status (visit.checkin), else the host's "My visitors",
 *                       else Today's log (visit.view), else the user's home screen
 *   /notifications    → the user's home screen (the bell lives in every header)
 */
import { Navigate, useParams } from 'react-router';
import { hasPermission, useAuth } from '@/auth/authContext';
import { areasFor, landingPathFor } from '@/auth/roles';
import type { AuthUser } from '@entrygate/shared';
import { PageSkeleton } from '@/components/PageSkeleton';

/**
 * Where a visit link from a notification should open for this user. Pure, so it is unit-tested.
 *
 * @param user - The signed-in user.
 * @param visitId - The visit the notification is about, if any.
 */
export function notificationTarget(user: AuthUser, visitId: string | undefined): string {
  if (!visitId) return landingPathFor(user);
  if (hasPermission(user, 'visit.checkin')) return `/guard/visit/${encodeURIComponent(visitId)}`;
  if (areasFor(user).includes('host')) return '/host';
  if (hasPermission(user, 'visit.view')) return '/guard/log';
  return landingPathFor(user);
}

/** Route element of `/visits/:visitId` and `/notifications`. */
export function NotificationLinkRedirect() {
  const { status, user } = useAuth();
  const { visitId } = useParams();
  if (status === 'loading') return <PageSkeleton />;
  if (status === 'anonymous' || !user) return <Navigate to="/login" replace />;
  return <Navigate to={notificationTarget(user, visitId)} replace />;
}
