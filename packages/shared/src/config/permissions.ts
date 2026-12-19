/**
 * @file config/permissions.ts
 * @module shared/config
 *
 * The permission catalogue (SYSTEM_DESIGN §8) and the default permission set of each system
 * role. Used by:
 *   - the API permission guard (`@RequirePermission('visit.checkin')`), which only accepts
 *     codes from this catalogue, so a typo fails at compile time;
 *   - the seed, which writes `role_permissions` for the system roles from `DEFAULT_ROLE_PERMISSIONS`;
 *   - the Config Studio "Roles & permissions" screen, which lists the catalogue with its labels.
 *
 * The defaults are only the starting point: admins can edit role permissions and create custom
 * roles, and the database (`role_permissions`) is what the guard checks at runtime.
 */
import { RoleCode } from '../enums.js';

/** One entry of the permission catalogue, as shown in the roles editor. */
export interface PermissionDefinition {
  /** Stable code stored in `role_permissions.permission`. */
  readonly code: string;
  /** Group heading in the roles editor. */
  readonly group: 'Visits' | 'Approvals' | 'Reports' | 'Security' | 'Administration' | 'Audit';
  /** Short English label (overridable through labels, step 6). */
  readonly label: string;
  /** One-sentence help text for admins. */
  readonly description: string;
}

/**
 * The MVP permission catalogue, in display order. Add new permissions here only; everything
 * else (types, guard, roles editor) derives from this list.
 */
export const PERMISSIONS = [
  {
    code: 'visit.checkin',
    group: 'Visits',
    label: 'Check visitors in',
    description: 'Register arriving visitors, look up repeat visitors and upload photos.',
  },
  {
    code: 'visit.checkout',
    group: 'Visits',
    label: 'Check visitors out',
    description: 'Scan badges or search visits to check visitors out.',
  },
  {
    code: 'visit.override',
    group: 'Visits',
    label: 'Admit without approval',
    description: 'Let a visitor in when approval is pending or timed out. A reason is required.',
  },
  {
    code: 'visit.edit',
    group: 'Visits',
    label: 'Edit visits',
    description: 'Correct visit details after check-in. A reason is required.',
  },
  {
    code: 'visit.view',
    group: 'Visits',
    label: 'View visits',
    description: 'See visits, who is inside now and visit timelines for the assigned sites.',
  },
  {
    code: 'visit.view_all_sites',
    group: 'Visits',
    label: 'View visits at all sites',
    description: 'See visits across every site of the organisation, not only assigned sites.',
  },
  {
    // Two-part code: role_permissions has a CHECK for `area.action` (ADR-049).
    code: 'visitor.mobile_view',
    group: 'Visits',
    label: 'See full mobile numbers',
    description:
      "See visitors' complete mobile numbers on screens and in report exports. Without it numbers are masked (98xxxxxx21).",
  },
  {
    code: 'invite.create',
    group: 'Visits',
    label: 'Invite visitors',
    description:
      'Pre-register own visitors (name, mobile, date and time) so the gate expects them. Phase 2, ADR-038.',
  },
  {
    code: 'invite.manage',
    group: 'Visits',
    label: 'Manage all invites',
    description: 'See, create, change and cancel invites of every host in the organisation.',
  },
  {
    code: 'approval.decide',
    group: 'Approvals',
    label: 'Approve visitors',
    description: 'Receive approval requests and approve or reject visitors.',
  },
  {
    code: 'report.view',
    group: 'Reports',
    label: 'View reports',
    description: 'Open the dashboard and visit reports.',
  },
  {
    code: 'report.export',
    group: 'Reports',
    label: 'Export reports',
    description: 'Download reports as Excel/CSV. Every export is recorded in the audit trail.',
  },
  {
    code: 'watchlist.manage',
    group: 'Security',
    label: 'Manage the watchlist',
    description: 'Add, edit and remove watchlist entries (alert or block at check-in).',
  },
  {
    code: 'org.manage',
    group: 'Administration',
    label: 'Manage sites, gates and employees',
    description: 'Create and edit sites, gates and employees (hosts), including CSV import.',
  },
  {
    code: 'user.manage',
    group: 'Administration',
    label: 'Manage users and roles',
    description: 'Create users, assign roles and sites, reset passwords.',
  },
  {
    code: 'config.manage',
    group: 'Administration',
    label: 'Configure the system',
    description: 'Use Config Studio: settings, forms, flows, policies, notifications, labels.',
  },
  {
    code: 'audit.view',
    group: 'Audit',
    label: 'View the audit trail',
    description: 'Search the audit log, visit timelines, user activity and integrity checks.',
  },
  {
    code: 'audit.export',
    group: 'Audit',
    label: 'Export the audit trail',
    description: 'Download audit records. The export itself is audited.',
  },
] as const satisfies readonly PermissionDefinition[];

/** A permission code from the catalogue, e.g. `'visit.checkin'`. */
export type Permission = (typeof PERMISSIONS)[number]['code'];

/** All permission codes, for `z.enum()` and quick lookups. */
export const PERMISSION_CODES = PERMISSIONS.map((p) => p.code) as [Permission, ...Permission[]];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSION_CODES);

/**
 * Type guard: is this string a permission from the catalogue?
 * Use it when reading `role_permissions` rows, which are plain strings in the database.
 *
 * @param value - Any string.
 * @returns `true` if it is a known permission code.
 */
export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

/**
 * Default permissions of each system role (seeded per tenant; editable afterwards).
 *
 * - SUPER_ADMIN and ADMIN get everything. SUPER_ADMIN differs by being allowed to manage
 *   tenants, which is not a tenant-level permission.
 * - SECURITY_ADMIN runs the gates: all visit actions, watchlist, reports and audit reading,
 *   but no configuration or user management.
 * - GUARD: check-in/out and viewing visits at assigned sites. No override by default, because
 *   admitting without approval is a client policy decision (§5.7 `onFinalTimeout`).
 * - HOST: approvals and inviting their own visitors (Step 8). "My visitors" and "My invites"
 *   are scoped to the host's own records by the service, not by `visit.view`, which would expose
 *   every visit at the site.
 * - SECURITY_ADMIN also manages every invite (`invite.manage`), as it runs the gates.
 * - AUDITOR: read-only audit access (§11.7).
 * - `visitor.mobile_view` (ADR-049): every role except GUARD sees visitors' full mobile numbers.
 *   Guards work on shared gate devices in public view, so lists, detail and badges stay masked.
 */
export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<RoleCode, readonly Permission[]>> = {
  [RoleCode.SUPER_ADMIN]: PERMISSION_CODES,
  [RoleCode.ADMIN]: PERMISSION_CODES,
  [RoleCode.SECURITY_ADMIN]: [
    'visit.checkin',
    'visit.checkout',
    'visit.override',
    'visit.edit',
    'visit.view',
    'visit.view_all_sites',
    'report.view',
    'report.export',
    'watchlist.manage',
    'audit.view',
    'invite.create',
    'invite.manage',
    'visitor.mobile_view',
  ],
  [RoleCode.GUARD]: ['visit.checkin', 'visit.checkout', 'visit.view'],
  [RoleCode.HOST]: ['approval.decide', 'invite.create', 'visitor.mobile_view'],
  [RoleCode.AUDITOR]: ['audit.view', 'audit.export', 'visitor.mobile_view'],
};
