/**
 * @file org-admin-rules.ts
 * @module org-admin
 *
 * Pure rules of the organisation set-up screens (ADR-027, contracts/org-admin.ts), kept free of
 * Prisma and Nest so they are unit tested on their own (org-admin-rules.spec.ts):
 *   - IANA time-zone validation of a site ({@link isValidTimeZone});
 *   - the permission diff of a role edit and the no-escalation rule
 *     ({@link planRolePermissions}): nobody may grant a permission they do not hold, while
 *     removing permissions is always allowed;
 *   - locked and reserved role codes ({@link isLockedRoleCode}, {@link isReservedRoleCode});
 *   - the permission catalogue as the roles matrix shows it ({@link permissionCatalogue}).
 */
import {
  LOCKED_ROLE_CODES,
  PERMISSIONS,
  type PermissionInfo,
  RoleCode,
  isPermission,
} from '@entrygate/shared';

// IANA names are Area/Location[/Sub] (or the single word UTC). The pattern refuses the
// ECMAScript offset zones (`+05:30`) that newer V8 versions also accept in Intl: the design
// stores named zones (§7 sites.timezone) and the contract promises IANA names.
const IANA_NAME = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;

/**
 * True when the value is an IANA time zone the runtime knows (e.g. `Asia/Kolkata`, `UTC`).
 * Checked by constructing an `Intl.DateTimeFormat`, which also accepts aliases such as
 * `Asia/Calcutta` that `Intl.supportedValuesOf('timeZone')` does not list.
 *
 * @param value - Candidate time zone.
 * @returns True for a usable IANA zone name.
 */
export function isValidTimeZone(value: string): boolean {
  if (!IANA_NAME.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param code - A role code.
 * @returns True for ADMIN / SUPER_ADMIN, whose permissions cannot be edited (409 ROLE_LOCKED).
 */
export function isLockedRoleCode(code: string): boolean {
  return LOCKED_ROLE_CODES.includes(code);
}

const SYSTEM_ROLE_CODES: ReadonlySet<string> = new Set(Object.values(RoleCode));

/**
 * System role codes are reserved for custom roles even when the tenant has no such role (the
 * seed never creates SUPER_ADMIN): a custom "HOST" or "SUPER_ADMIN" would be mistaken for the
 * real one by the host-login code and the web's landing logic.
 *
 * @param code - Upper-cased role code.
 * @returns True when a custom role may not use it.
 */
export function isReservedRoleCode(code: string): boolean {
  return SYSTEM_ROLE_CODES.has(code);
}

/** Result of {@link planRolePermissions}. */
export interface RolePermissionPlan {
  /** The permission set after the change: distinct, sorted. */
  next: string[];
  /** Codes granted by this change. */
  added: string[];
  /** Codes taken away by this change. */
  removed: string[];
  /** Requested codes that are not in the catalogue (400 UNKNOWN_PERMISSION). */
  unknown: string[];
  /** Added codes the actor does not hold (403 CANNOT_GRANT_PERMISSION). */
  notHeld: string[];
}

/**
 * Computes a role's permission change and checks it against the actor's own permissions.
 * Only ADDED permissions must be held by the actor: keeping a permission the role already had,
 * or removing one, escalates nothing. That lets a limited admin edit the name of a role that
 * holds more than they do without being blocked.
 *
 * @param current   - The role's permissions now (empty for a new role).
 * @param requested - The permissions asked for.
 * @param held      - The actor's effective permissions.
 * @returns The plan; the caller refuses it when `unknown` or `notHeld` is non-empty.
 */
export function planRolePermissions(
  current: readonly string[],
  requested: readonly string[],
  held: ReadonlySet<string>,
): RolePermissionPlan {
  const unknown = [...new Set(requested.filter((p) => !isPermission(p)))].sort();
  const next: string[] = [...new Set(requested.filter((p) => isPermission(p)))].sort();
  const before = new Set(current);
  const after: ReadonlySet<string> = new Set(next);
  const added = next.filter((p) => !before.has(p));
  const removed = [...before].filter((p) => !after.has(p)).sort();
  const notHeld = added.filter((p) => !held.has(p));
  return { next, added, removed, unknown, notHeld };
}

/**
 * The permission catalogue for the roles matrix (`GET /admin/permissions`), in display order.
 * Derived from the shared PERMISSIONS list, the single source of group, label and description.
 *
 * @returns One entry per permission.
 */
export function permissionCatalogue(): PermissionInfo[] {
  return PERMISSIONS.map((p) => ({
    code: p.code,
    group: p.group,
    label: p.label,
    description: p.description,
  }));
}
