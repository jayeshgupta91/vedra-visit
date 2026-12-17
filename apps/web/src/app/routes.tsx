/**
 * @file app/routes.tsx
 * @module web/app
 *
 * The route table (React Router 8 data router). One area per role under its own layout:
 *   /login            public
 *   /guard/*          tablet layout   (visit.checkin | visit.checkout | visit.view)
 *   /host/*           phone layout    (approval.decide)
 *   /admin/*          desktop layout  (any admin permission)
 *   /auditor/*        audit workspace (audit.view)
 * Every area and page is a lazy chunk (`lazy()`), so the guard tablet downloads only guard code
 * (CONVENTIONS §7 performance budget). Each page route is also wrapped in `<RequirePermission>`
 * with its own permission; the API enforces the same permissions again.
 */
import { createBrowserRouter, createMemoryRouter, Outlet, type RouteObject } from 'react-router';
import type { ComponentType } from 'react';
import type { Permission } from '@entrygate/shared';
import { RequirePermission } from '@/auth/Can';
import { ADMIN_AREA_PERMISSIONS, GUARD_AREA_PERMISSIONS } from '@/auth/roles';
import { LazyErrorPage, LazyNotFoundPage } from '@/components/LazyStatusPages';
import { PageSkeleton } from '@/components/PageSkeleton';
import { HomeRedirect } from './HomeRedirect';
import { RootLayout } from './RootLayout';

type Loader = () => Promise<{ default: ComponentType }>;

/** A lazy route that renders a layout component (it renders its own `<Outlet />`). */
function layout(load: Loader, screens = false): Pick<RouteObject, 'lazy'> {
  return {
    lazy: async () => {
      if (screens) await import('@/i18n/screens');
      return { Component: (await load()).default };
    },
  };
}

/**
 * A lazy page route wrapped in the permission guard.
 *
 * @param load - Dynamic import of the page module (default export = component).
 * @param permission - Permission(s) required; omit for "any user of the area".
 */
function page(
  load: Loader,
  permission?: Permission | readonly Permission[],
  screens = true,
): Pick<RouteObject, 'lazy'> {
  return {
    lazy: async () => {
      // Screen labels are a separate chunk, loaded with the page (not part of the guard home route).
      if (screens) await import('@/i18n/screens');
      const Page = (await load()).default;
      return {
        Component: () => (
          <RequirePermission permission={permission}>
            <Page />
          </RequirePermission>
        ),
      };
    },
  };
}

/** Area guard: logged in + at least one of the area permissions, then the lazy layout. */
function area(
  path: string,
  permission: readonly Permission[],
  load: Loader,
  children: RouteObject[],
): RouteObject {
  return {
    path,
    element: (
      <RequirePermission permission={permission}>
        <Outlet />
      </RequirePermission>
    ),
    // Every area except the guard loads the lazy screen labels with its layout (host ring, admin).
    children: [{ ...layout(load, path !== 'guard'), children }],
  };
}

/** All routes of the app. Exported separately so tests can mount them in a memory router. */
export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement: <LazyErrorPage />,
    hydrateFallbackElement: <PageSkeleton />,
    children: [
      { index: true, element: <HomeRedirect /> },
      // Login is its own chunk: a guard with a restored session never downloads it.
      { path: 'login', ...layout(() => import('@/pages/LoginPage')) },
      {
        path: 'no-access',
        element: (
          <RequirePermission>
            <Outlet />
          </RequirePermission>
        ),
        children: [{ index: true as const, ...page(() => import('@/pages/NoAccessPage')) }],
      },

      area('guard', GUARD_AREA_PERMISSIONS, () => import('@/layouts/GuardLayout'), [
        {
          index: true as const,
          ...page(() => import('@/pages/guard/GuardHomePage'), undefined, false),
        },
        { path: 'check-in', ...page(() => import('@/pages/guard/CheckInPage'), 'visit.checkin') },
        {
          path: 'check-out',
          ...page(() => import('@/pages/guard/CheckOutPage'), 'visit.checkout'),
        },
        {
          path: 'visit/:visitId',
          ...page(() => import('@/pages/guard/VisitStatusPage'), 'visit.checkin'),
        },
        { path: 'inside', ...page(() => import('@/pages/guard/InsideNowPage'), 'visit.view') },
        { path: 'log', ...page(() => import('@/pages/guard/TodayLogPage'), 'visit.view') },
      ]),

      area('host', ['approval.decide'], () => import('@/layouts/HostLayout'), [
        { index: true as const, ...page(() => import('@/pages/host/MyVisitorsPage')) },
        {
          path: 'approvals',
          ...page(() => import('@/pages/host/ApprovalsPage'), 'approval.decide'),
        },
        { path: 'settings', ...page(() => import('@/pages/host/HostSettingsPage')) },
      ]),

      area('admin', ADMIN_AREA_PERMISSIONS, () => import('@/layouts/AdminLayout'), [
        // Dashboard for report.view; other admin roles are redirected to their first page (n9).
        { index: true as const, ...page(() => import('@/pages/admin/AdminHomePage')) },
        {
          path: 'config',
          ...page(() => import('@/pages/admin/ConfigStudioPage'), 'config.manage'),
        },
        { path: 'users', ...page(() => import('@/pages/admin/UsersPage'), 'user.manage') },
        { path: 'roles', ...page(() => import('@/pages/admin/RolesPage'), 'user.manage') },
        { path: 'sites', ...page(() => import('@/pages/admin/SitesPage'), 'org.manage') },
        {
          path: 'watchlist',
          ...page(() => import('@/pages/admin/WatchlistPage'), 'watchlist.manage'),
        },
        { path: 'reports', ...page(() => import('@/pages/admin/ReportsPage'), 'report.view') },
        { path: 'audit', ...page(() => import('@/pages/admin/AuditPage'), 'audit.view') },
      ]),

      area('auditor', ['audit.view'], () => import('@/layouts/AuditorLayout'), [
        {
          index: true as const,
          ...page(() => import('@/pages/auditor/AuditLogPage'), 'audit.view'),
        },
        {
          path: 'timeline',
          ...page(() => import('@/pages/auditor/VisitTimelinePage'), 'audit.view'),
        },
      ]),

      { path: '*', element: <LazyNotFoundPage /> },
    ],
  },
];

/** The browser router used by the app. */
export function createAppRouter() {
  return createBrowserRouter(routes);
}

/** A memory router for tests, starting at `initialEntries`. */
export function createTestRouter(initialEntries: string[]) {
  return createMemoryRouter(routes, { initialEntries });
}
