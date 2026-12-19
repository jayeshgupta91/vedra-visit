/**
 * @file auth/roles.ts
 * @module web/auth
 *
 * Which part of the app a user lands in after login: guard (tablet), host (phone), admin
 * (desktop) or auditor. The area the user was last in on this device wins (auth/lastArea.ts).
 * The HOST role always gets the host screens only; every other role (system or custom) gets the
 * areas its permissions allow (ADR-041). The host area is added to
 * those only for a user who receives visitors and can act on them.
 */
import type { AuthUser, Permission, RoleCode } from '@entrygate/shared';
import { lastAreaOf } from './lastArea';

// The role code is written as a string literal checked against the shared `RoleCode` type:
// importing the `RoleCode` value would pull the whole shared barrel (and Zod) into the main bundle.
const HOST = 'HOST' satisfies RoleCode;

/** The four role areas of the app. */
export type RoleArea = 'guard' | 'host' | 'admin' | 'auditor';

/** Permissions that make the admin area useful (any one is enough to open it). */
export const ADMIN_AREA_PERMISSIONS: readonly Permission[] = [
  'report.view',
  'config.manage',
  'user.manage',
  'org.manage',
  'audit.view',
  'watchlist.manage',
];

/** Permissions that open the guard area. */
export const GUARD_AREA_PERMISSIONS: readonly Permission[] = [
  'visit.checkin',
  'visit.checkout',
  'visit.view',
];

/** Permissions that open the host area (approve visitors and/or pre-register them). */
export const HOST_AREA_PERMISSIONS: readonly Permission[] = ['approval.decide', 'invite.create'];

/** Permissions that open the auditor area. */
export const AUDITOR_AREA_PERMISSIONS: readonly Permission[] = ['audit.view'];

/**
 * What makes the admin area *available* to a user. `audit.view` alone does not: a read-only auditor
 * belongs in the auditor area (which is built for reading the audit trail), while the admin area
 * (still reachable by URL with `audit.view`, see the route guard) is for roles that manage things.
 */
const ADMIN_AVAILABLE_PERMISSIONS: readonly Permission[] = ADMIN_AREA_PERMISSIONS.filter(
  (p) => p !== 'audit.view',
);

const AREA_PERMISSIONS: Record<RoleArea, readonly Permission[]> = {
  admin: ADMIN_AVAILABLE_PERMISSIONS,
  host: HOST_AREA_PERMISSIONS,
  guard: GUARD_AREA_PERMISSIONS,
  auditor: AUDITOR_AREA_PERMISSIONS,
};

/**
 * Every area the user may open, in a fixed order (admin, host, gate, audit), for the
 * "Switch screen" control.
 *
 * - Role HOST sees the host screens only, whatever else the role holds, so a host login is
 *   never confused by other screens.
 * - Any other role gets the areas its permissions allow. The host screens are added only for a
 *   user who receives visitors (the API sends `employeeId` on `/me` only then) and can act on
 *   them (`approval.decide` or `invite.create`), e.g. a director with admin rights.
 * - The auditor area is left out when the admin area is available: the admin area already
 *   has the audit screens, so offering both would only confuse.
 *
 * @param user - The logged-in user.
 * @returns The areas; a single entry means there is nothing to switch to.
 */
export function areasFor(user: AuthUser): RoleArea[] {
  if (user.role.code === HOST) return ['host'];
  const has = (p: Permission) => user.permissions.includes(p);
  const areas = (['admin', 'host', 'guard', 'auditor'] as const).filter((a) => {
    if (!AREA_PERMISSIONS[a].some(has)) return false;
    return a !== 'host' || Boolean(user.employeeId);
  });
  return areas.includes('admin') ? areas.filter((a) => a !== 'auditor') : areas;
}

/** Landing priority: the first available area wins (differs from the switcher order). */
const LANDING_ORDER: readonly RoleArea[] = ['admin', 'guard', 'host', 'auditor'];

/**
 * Chooses the default area for a user (no remembered area): host for an admin who also receives
 * visitors (e.g. a director: approving their own visitors is the daily task, the admin screens
 * are occasional), otherwise the first available of admin, guard, host, auditor
 * (see {@link areasFor}).
 *
 * @param user - The logged-in user.
 * @returns The area; `null` when the role can do nothing in the web app.
 */
export function areaFor(user: AuthUser): RoleArea | null {
  const areas = areasFor(user);
  if (areas.includes('admin') && areas.includes('host')) return 'host';
  return LANDING_ORDER.find((a) => areas.includes(a)) ?? null;
}

/** Base path of each area. */
export const AREA_PATH: Record<RoleArea, string> = {
  guard: '/guard',
  host: '/host',
  admin: '/admin',
  auditor: '/auditor',
};

/**
 * The URL to open after login (or for `/`).
 *
 * @param user - The logged-in user.
 * @returns The landing path; `/no-access` when the role can do nothing in the web app.
 */
export function landingPathFor(user: AuthUser): string {
  const area = areaFor(user);
  return area ? AREA_PATH[area] : '/no-access';
}

/**
 * The URL to open when the app starts (`/`) or after login: the area the user was last in on
 * this device (auth/lastArea.ts), when they may still open it, else {@link landingPathFor}.
 *
 * @param user - The logged-in user.
 * @returns The home path.
 */
export function homePathFor(user: AuthUser): string {
  const last = lastAreaOf(user.id);
  return last && areasFor(user).includes(last) ? AREA_PATH[last] : landingPathFor(user);
}
