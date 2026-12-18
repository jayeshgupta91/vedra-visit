/**
 * @file people-rules.ts
 * @module admin-users
 *
 * Pure rules of people administration (ADR-025), kept free of Prisma and Nest so they are unit
 * tested on their own (people-rules.spec.ts):
 *   - which roles a tenant admin may assign ({@link isAssignableRoleCode});
 *   - which login methods an account has, and what an update leaves of them
 *     ({@link planLoginMethods});
 *   - the audit snapshots of a staff user and an employee: field names plus non-personal values
 *     only (CLAUDE.md rule 5). Names, emails, phones and departments are diffed as `"[changed]"`;
 *     secrets are never part of a snapshot, only "has a password/PIN login" flags;
 *   - the manager-cycle check of the employee reporting line ({@link wouldCreateManagerCycle}).
 */
import { RoleCode } from '@entrygate/shared';

/**
 * Roles that are not assignable on the staff screen: SUPER_ADMIN is the Vedra Tech operator,
 * HOST logins are created from the employee screen (they need the employee link).
 */
export const NON_ASSIGNABLE_ROLE_CODES: readonly string[] = [RoleCode.SUPER_ADMIN, RoleCode.HOST];

/**
 * @param code - A role code.
 * @returns True when a tenant admin may give this role to a staff user.
 */
export function isAssignableRoleCode(code: string): boolean {
  return !NON_ASSIGNABLE_ROLE_CODES.includes(code);
}

/** The login-relevant columns of a user. */
export interface LoginColumns {
  email: string | null;
  passwordHash: string | null;
  employeeCode: string | null;
  pinHash: string | null;
}

/** Result of {@link planLoginMethods}. */
export interface LoginPlan {
  /** Hash columns to write: a hash becomes null when its identifier (email/code) is removed. */
  passwordHash: string | null;
  pinHash: string | null;
  /** Usable methods after the update. */
  passwordLogin: boolean;
  pinLogin: boolean;
  /** True when a method the user had is gone (their sessions are revoked). */
  methodRemoved: boolean;
}

/**
 * What an update of email / employee code does to the user's login methods. A password needs
 * an email and a PIN needs an employee code; when the identifier is removed, the now-unusable
 * hash is cleared too, so re-adding the email later does not silently revive an old password.
 *
 * @param current - The stored columns.
 * @param next    - Email and employee code after the update (null = removed).
 * @returns The hash columns to store and the resulting methods. The caller refuses the update
 *          with 400 LOGIN_METHOD_REQUIRED when neither method is left.
 */
export function planLoginMethods(
  current: LoginColumns,
  next: { email: string | null; employeeCode: string | null },
): LoginPlan {
  const passwordHash = next.email ? current.passwordHash : null;
  const pinHash = next.employeeCode ? current.pinHash : null;
  const before = loginMethods(current);
  const passwordLogin = Boolean(next.email && passwordHash);
  const pinLogin = Boolean(next.employeeCode && pinHash);
  return {
    passwordHash,
    pinHash,
    passwordLogin,
    pinLogin,
    methodRemoved: (before.passwordLogin && !passwordLogin) || (before.pinLogin && !pinLogin),
  };
}

/**
 * @param user - Login columns.
 * @returns Whether password and PIN login are usable.
 */
export function loginMethods(user: LoginColumns): { passwordLogin: boolean; pinLogin: boolean } {
  return {
    passwordLogin: Boolean(user.email && user.passwordHash),
    pinLogin: Boolean(user.employeeCode && user.pinHash),
  };
}

/**
 * Personal-data fields of the snapshots below: diffed as `"[changed]"`, never with their value.
 * `sites` is the id list: not personal, but the contract asks for the count only (`siteCount`).
 */
export const STAFF_REDACTED_FIELDS: readonly string[] = ['name', 'email', 'phone', 'sites'];
/** Personal-data fields of the employee snapshot. */
export const EMPLOYEE_REDACTED_FIELDS: readonly string[] = ['name', 'email', 'phone', 'department'];

/** What a staff user snapshot is built from. */
export interface StaffSnapshotSource extends LoginColumns {
  name: string;
  phone: string | null;
  roleCode: string;
  siteIds: readonly string[];
  isActive: boolean;
  /** Linked employee ("Also a host"); an organisation id, recorded as is. */
  employeeId?: string | null;
}

/**
 * The audit view of a staff user, for `diff(before, after, { redact: STAFF_REDACTED_FIELDS })`.
 * The flag names avoid the words "password"/"pin" at the end on purpose: the audit redaction
 * masks any key ending in them, and a yes/no flag is safe to record.
 *
 * @param u - The user.
 * @returns A flat object (no hashes).
 */
export function staffAuditSnapshot(u: StaffSnapshotSource): Record<string, unknown> {
  const methods = loginMethods(u);
  return {
    name: u.name,
    email: u.email,
    phone: u.phone,
    employeeCode: u.employeeCode,
    roleCode: u.roleCode,
    sites: [...u.siteIds].sort().join(','),
    siteCount: u.siteIds.length,
    isActive: u.isActive,
    passwordLoginEnabled: methods.passwordLogin,
    pinLoginEnabled: methods.pinLogin,
    linkedEmployeeId: u.employeeId ?? null,
  };
}

/** What an employee snapshot is built from. */
export interface EmployeeSnapshotSource {
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  department: string | null;
  siteId: string;
  managerId: string | null;
  isActive: boolean;
}

/**
 * The audit view of an employee, for `diff(before, after, { redact: EMPLOYEE_REDACTED_FIELDS })`.
 * The code, site id and manager id are organisation identifiers, not personal values.
 *
 * @param e - The employee.
 * @returns A flat object.
 */
export function employeeAuditSnapshot(e: EmployeeSnapshotSource): Record<string, unknown> {
  return {
    code: e.code,
    name: e.name,
    phone: e.phone,
    email: e.email,
    department: e.department,
    siteId: e.siteId,
    managerId: e.managerId,
    isActive: e.isActive,
  };
}

/**
 * True when making `managerId` the manager of `employeeId` closes a loop in the reporting line
 * (A → B → … → A). The DB only refuses the direct self-reference; longer cycles are the API's
 * job (migration `init_org_access_audit`). A loop would make "escalate to the host's manager"
 * (§5.7) never end.
 *
 * @param employeeId - The employee being edited.
 * @param managerId  - The proposed manager.
 * @param managerOf  - Current manager of every employee of the tenant (id → manager id).
 * @returns True for a cycle, including the trivial `managerId === employeeId`.
 */
export function wouldCreateManagerCycle(
  employeeId: string,
  managerId: string,
  managerOf: ReadonlyMap<string, string | null>,
): boolean {
  const seen = new Set<string>();
  let cursor: string | null = managerId;
  while (cursor) {
    if (cursor === employeeId) return true;
    // A pre-existing loop elsewhere must not hang the request.
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = managerOf.get(cursor) ?? null;
  }
  return false;
}

/**
 * The sites of an employee's linked login after the employee moved from one site to another:
 * a HOST login works at exactly the employee's site; another role (a staff user who is also an
 * employee) keeps its other sites, with the old employee site replaced by the new one.
 *
 * @param roleCode  - The login's role.
 * @param siteIds   - The login's sites now.
 * @param oldSiteId - The employee's site before the change.
 * @param newSiteId - The employee's site after the change.
 * @returns The login's sites after the change.
 */
export function linkedUserSiteIds(
  roleCode: string,
  siteIds: readonly string[],
  oldSiteId: string,
  newSiteId: string,
): string[] {
  if (roleCode === RoleCode.HOST) return [newSiteId];
  return distinct([...siteIds.filter((s) => s !== oldSiteId), newSiteId]);
}

/**
 * @param ids - Ids, possibly repeated.
 * @returns The distinct ids in first-seen order.
 */
export function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
