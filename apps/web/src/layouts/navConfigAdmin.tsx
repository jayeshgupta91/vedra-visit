/**
 * @file layouts/navConfigAdmin.tsx
 * @module web/layouts
 *
 * The admin sider and auditor navigation entries (see navConfig.tsx for the shared type and the
 * guard / host lists). Separate so the many icons these lists need are not downloaded by a guard
 * tablet, which never shows them (guard route budget, CONVENTIONS §7).
 */
import {
  AuditOutlined,
  BarChartOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  DashboardOutlined,
  EnvironmentOutlined,
  EyeOutlined,
  FormOutlined,
  HistoryOutlined,
  ProfileOutlined,
  SafetyOutlined,
  SettingOutlined,
  TeamOutlined,
  SafetyCertificateOutlined,
  UnorderedListOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons';
import type { NavItem } from './navConfig';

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
    key: 'invites',
    path: '/admin/invites',
    labelKey: 'inv.nav.invites',
    icon: <CalendarOutlined />,
    permission: 'invite.manage',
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
    key: 'integrity',
    path: '/admin/integrity',
    labelKey: 'nav.admin.integrity',
    icon: <SafetyOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'activity',
    path: '/admin/activity',
    labelKey: 'a7.nav.activity',
    icon: <ProfileOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'jobs',
    path: '/admin/jobs',
    labelKey: 'a7.nav.jobs',
    icon: <ClockCircleOutlined />,
    permission: ['config.manage', 'audit.view'],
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
  {
    key: 'integrity',
    path: '/auditor/integrity',
    labelKey: 'nav.auditor.integrity',
    icon: <SafetyOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'activity',
    path: '/auditor/activity',
    labelKey: 'a7.nav.activity',
    icon: <ProfileOutlined />,
    permission: 'audit.view',
  },
  {
    key: 'jobs',
    path: '/auditor/jobs',
    labelKey: 'a7.nav.jobs',
    icon: <ClockCircleOutlined />,
    permission: 'audit.view',
  },
];
