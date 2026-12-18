/**
 * @file pages/admin/AdminHomePage.tsx
 * @module web/pages/admin
 *
 * The `/admin` index route. Shows the dashboard to users with `report.view`; everyone else who
 * can open the admin area (a custom role with only `config.manage`, for example) is redirected to
 * the first admin page their role allows, instead of seeing "no access" on the landing page.
 * Governing permission: none on the route itself; the dashboard needs `report.view` and every
 * other page enforces its own permission (app/routes.tsx).
 */
import { Navigate } from 'react-router';
import { useAuth, useCan } from '@/auth/authContext';
import { firstPermittedPath } from '@/layouts/navConfig';
import { ADMIN_NAV } from '@/layouts/navConfigAdmin';
import DashboardPage from './DashboardPage';

/** Admin landing: dashboard, or a redirect to the first permitted admin page. */
export default function AdminHomePage() {
  const { user } = useAuth();
  const canSeeDashboard = useCan('report.view');
  if (canSeeDashboard) return <DashboardPage />;
  return <Navigate to={firstPermittedPath(ADMIN_NAV, user) ?? '/no-access'} replace />;
}
