/**
 * @file layouts/navConfig.tsx
 * @module web/layouts
 *
 * The navigation entries of each role area: path, label key, icon and the permission that
 * shows them. One definition feeds the guard tiles, the host bottom nav, the admin sider and
 * the Ctrl+K command palette, so a screen is added in exactly one place (plus its route).
 * Entries the user has no permission for are hidden (the API still enforces access).
 */
import type { ReactNode } from 'react';
import {
  ApartmentOutlined,
  AuditOutlined,
  BarChartOutlined,
  BellOutlined,
  DashboardOutlined,
  EnvironmentOutlined,
  EyeOutlined,
  FormOutlined,
  HistoryOutlined,
  ScanOutlined,
  SettingOutlined,
  TeamOutlined,
  SafetyCertificateOutlined,
  UnorderedListOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons';
import type { AuthUser, Permission } from '@entrygate/shared';
import { hasPermission } from '@/auth/authContext';
import type { LabelKey } from '@/i18n/en';

/** One navigation entry. */
export interface NavItem {
  /** Stable key (also the menu key). */
  key: string;
  /** Absolute path. */
  path: string;
  /** Label key of the entry text. */
  labelKey: LabelKey;
  /** Optional label key of a one-line description (guard tiles). */
  descKey?: LabelKey;
  /** Icon. */
  icon: ReactNode;
  /** Permission(s) that show the entry; omit for everyone in the area. */
  permission?: Permission | readonly Permission[];
  /** Entries of the gate group open the guard screens from the admin console (a supervisor's daily work). */
  group?: 'gate';
}

/** Guard home tiles: the four daily actions. */
export const GUARD_NAV: readonly NavItem[] = [
  {
    key: 'check-in',
    path: '/guard/check-in',
    labelKey: 'nav.guard.checkIn',
    descKey: 'guard.checkIn.desc',
    icon: <FormOutlined />,
    permission: 'visit.checkin',
  },
  {
    key: 'check-out',
    path: '/guard/check-out',
    labelKey: 'nav.guard.checkOut',
    descKey: 'guard.checkOut.desc',
    icon: <ScanOutlined />,
    permission: 'visit.checkout',
  },
  {
    key: 'inside',
    path: '/guard/inside',
    labelKey: 'nav.guard.inside',
    descKey: 'guard.inside.desc',
    icon: <TeamOutlined />,
    permission: 'visit.view',
  },
  {
    key: 'log',
    path: '/guard/log',
    labelKey: 'nav.guard.log',
    descKey: 'guard.log.desc',
    icon: <UnorderedListOutlined />,
    permission: 'visit.view',
  },
];

/** Host bottom navigation (phone, three items so each target is large). */
export const HOST_NAV: readonly NavItem[] = [
  { key: 'visitors', path: '/host', labelKey: 'nav.host.visitors', icon: <TeamOutlined /> },
  {
    key: 'approvals',
    path: '/host/approvals',
    labelKey: 'nav.host.approvals',
    icon: <BellOutlined />,
    permission: 'approval.decide',
  },
  {
    key: 'settings',
    path: '/host/settings',
    labelKey: 'nav.host.settings',
    icon: <SettingOutlined />,
  },
];

/**
 * Admin sider entries. The security supervisor (SECURITY_ADMIN: visit.*, report.*, watchlist.manage,
 * audit.view) lands here, so the "gate" group links straight to the guard screens (Inside now,
 * Today's log, Check-in) and the guard header links back: no dead ends in either direction.
 */
export const ADMIN_NAV: readonly NavItem[] = [
  {
    key: 'dashboard',
    path: '/admin',
    labelKey: 'nav.admin.dashboard',
    icon: <DashboardOutlined />,
    permission: 'report.view',
  },
  {
    key: 'config',
    path: '/admin/config',
    labelKey: 'nav.admin.config',
    icon: <SettingOutlined />,
    permission: 'config.manage',
  },
  {
    key: 'users',
    path: '/admin/users',
    labelKey: 'nav.admin.users',
    icon: <UserSwitchOutlined />,
    permission: 'user.manage',
  },
  {
    key: 'roles',
    path: '/admin/roles',
    labelKey: 'nav.admin.roles',
    icon: <SafetyCertificateOutlined />,
    permission: 'user.manage',
  },
  {
    key: 'sites',
    path: '/admin/sites',
    labelKey: 'nav.admin.sites',
    icon: <EnvironmentOutlined />,
    permission: 'org.manage',
  },
  {
    key: 'watchlist',
    path: '/admin/watchlist',
    labelKey: 'nav.admin.watchlist',
    icon: <EyeOutlined />,
    permission: 'watchlist.manage',
  },
  {
    key: 'reports',
    path: '/admin/reports',
    labelKey: 'nav.admin.reports',
    icon: <BarChartOutlined />,
    permission: 'report.view',
  },
  {
    key: 'audit',
    path: '/admin/audit',
    labelKey: 'nav.admin.audit',
    icon: <AuditOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'gate-inside',
    path: '/guard/inside',
    labelKey: 'nav.guard.inside',
    icon: <TeamOutlined />,
    permission: 'visit.view',
    group: 'gate',
  },
  {
    key: 'gate-log',
    path: '/guard/log',
    labelKey: 'nav.guard.log',
    icon: <UnorderedListOutlined />,
    permission: 'visit.view',
    group: 'gate',
  },
  {
    key: 'gate-check-in',
    path: '/guard/check-in',
    labelKey: 'nav.guard.checkIn',
    icon: <FormOutlined />,
    permission: 'visit.checkin',
    group: 'gate',
  },
];

/** Auditor entries. */
export const AUDITOR_NAV: readonly NavItem[] = [
  {
    key: 'log',
    path: '/auditor',
    labelKey: 'nav.auditor.log',
    icon: <AuditOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'timeline',
    path: '/auditor/timeline',
    labelKey: 'nav.auditor.timeline',
    icon: <HistoryOutlined />,
    permission: 'audit.view',
  },
];

/** Icon used for the brand mark next to the app name. */
export const BRAND_ICON = <ApartmentOutlined />;

/**
 * The first entry of a navigation list that the user is allowed to open. Used by the admin index
 * route: a custom role without `report.view` (e.g. config only) is sent to its first permitted
 * page instead of seeing "Forbidden" on the dashboard.
 *
 * @param items - A nav list (e.g. {@link ADMIN_NAV}), in display order.
 * @param user - The logged-in user.
 * @returns The path, or null when the user may open none of them.
 */
export function firstPermittedPath(
  items: readonly NavItem[],
  user: AuthUser | null,
): string | null {
  const item = items.find((i) => !i.permission || hasPermission(user, i.permission));
  return item?.path ?? null;
}
