/**
 * @file app/HomeRedirect.tsx
 * @module web/app
 *
 * The `/` route (the installed app's start URL): sends a logged-in user to the area they were
 * last in, else the home area of their role (auth/roles.ts `homePathFor`), and a
 * logged-out visitor to the login page. Shows a skeleton while the silent refresh runs, so a
 * reload never flashes the login page for someone who is still logged in.
 */
import { Navigate } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { homePathFor } from '@/auth/roles';
import { PageSkeleton } from '@/components/PageSkeleton';

/** Redirects to the role landing page or the login page. */
export function HomeRedirect() {
  const { status, user } = useAuth();
  if (status === 'loading') return <PageSkeleton />;
  if (status === 'anonymous' || !user) return <Navigate to="/login" replace />;
  return <Navigate to={homePathFor(user)} replace />;
}
