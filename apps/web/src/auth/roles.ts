/**
 * @file auth/roles.ts
 * @module web/auth
 *
 * Which part of the app a user lands in after login: guard (tablet), host (phone), admin
 * (desktop) or auditor. System roles map directly; custom roles (tenants can create their own)
 * are placed by what they are allowed to do, so they still get a sensible home screen.
 */
import type { AuthUser, Permission, RoleCode } from '@entrygate/shared';

// Role codes are written as string literals checked against the shared `RoleCode` type: importing
// the `RoleCode` value would pull the whole shared barrel (and Zod) into the main bundle.
const SUPER_ADMIN = 'SUPER_ADMIN' satisfies RoleCode;
const ADMIN = 'ADMIN' satisfies RoleCode;
const SECURITY_ADMIN = 'SECURITY_ADMIN' satisfies RoleCode;
const GUARD = 'GUARD' satisfies RoleCode;
const HOST = 'HOST' satisfies RoleCode;
const AUDITOR = 'AUDITOR' satisfies RoleCode;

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

/**
 * Chooses the area a user lands in after login.
 *
 * @param user - The logged-in user.
 * @returns The area; `auditor` when nothing more specific applies but the user can read audit.
 */
export function areaFor(user: AuthUser): RoleArea | null {
  switch (user.role.code) {
    case SUPER_ADMIN:
    case ADMIN:
    case SECURITY_ADMIN:
      return 'admin';
    case GUARD:
      return 'guard';
    case HOST:
      return 'host';
    case AUDITOR:
      return 'auditor';
    default:
      break;
  }
  // Custom role: most specific capability wins.
  const has = (p: Permission) => user.permissions.includes(p);
  if (has('config.manage') || has('user.manage') || has('org.manage')) return 'admin';
  // A supervisor-style custom role (watchlist + gate actions) works from the admin console.
  if (has('watchlist.manage')) return 'admin';
  if (has('visit.checkin') || has('visit.checkout')) return 'guard';
  if (has('approval.decide')) return 'host';
  if (has('audit.view')) return 'auditor';
  if (has('report.view')) return 'admin';
  return null;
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
