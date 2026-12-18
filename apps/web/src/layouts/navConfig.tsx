/**
 * @file layouts/navConfig.tsx
 * @module web/layouts
 *
 * The navigation entries of each role area: path, label key, icon and the permission that
 * shows them. One definition feeds the guard tiles, the host bottom nav, the admin sider and
 * the Ctrl+K command palette, so a screen is added in exactly one place (plus its route).
 * The admin and auditor lists live in navConfigAdmin.tsx: their icons are not part of the guard
 * route's first download (CONVENTIONS §7 budget).
 * Entries the user has no permission for are hidden (the API still enforces access).
 */
import type { ReactNode } from 'react';
import {
  ApartmentOutlined,
  BellOutlined,
  CalendarOutlined,
  FormOutlined,
  ScanOutlined,
  SettingOutlined,
  TeamOutlined,
  UnorderedListOutlined,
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
  /** Hide the entry unless this boolean flag of `useConfig()` is on (e.g. invites switched off). */
  requiresConfig?: 'inviteEnabled';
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

/** Host bottom navigation (phone: up to four items, each a large target; Invites needs `invite.enabled`). */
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
    key: 'invites',
    path: '/host/invites',
    labelKey: 'inv.nav.invites',
    icon: <CalendarOutlined />,
    permission: ['invite.create', 'invite.manage'],
    requiresConfig: 'inviteEnabled',
  },
  {
    key: 'settings',
    path: '/host/settings',
    labelKey: 'nav.host.settings',
    icon: <SettingOutlined />,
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
