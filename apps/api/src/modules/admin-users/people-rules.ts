/**
 * @file people-rules.ts
 * @module admin-users
 *
 * Pure rules of people administration (ADR-025, ADR-041), kept free of Prisma and Nest so they
 * are unit tested on their own (people-rules.spec.ts):
 *   - which roles a tenant admin may assign ({@link isAssignableRoleCode});
 *   - whether a user can sign in, and what an update of the sign-in identifiers (email, mobile)
 *     does to the password ({@link planPasswordLogin});
 *   - whether a user receives visitors (the HOST role always does, {@link receivesVisitors});
 *   - the audit snapshots of a user and of their host record: field names plus non-personal
 *     values only (CLAUDE.md rule 5). Names, emails, phones and departments are diffed as
 *     `"[changed]"`; secrets are never part of a snapshot, only a "can sign in" flag;
 *   - the manager-cycle check of the reporting line ({@link wouldCreateManagerCycle});
 *   - a made-up employee code for a host created without one ({@link generatedEmployeeCode}).
 */
import { RoleCode } from '@entrygate/shared';

/** SUPER_ADMIN is the Vedra Tech operator: never assignable, never listed to tenant admins. */
export const NON_ASSIGNABLE_ROLE_CODES: readonly string[] = [RoleCode.SUPER_ADMIN];

/**
 * @param code - A role code.
 * @returns True when a tenant admin may give this role to a user (HOST included, ADR-041).
 */
export function isAssignableRoleCode(code: string): boolean {
  return !NON_ASSIGNABLE_ROLE_CODES.includes(code);
}

/**
 * "Receives visitors" after a save: the HOST role always does (a host who cannot be picked at
 * the gate would make no sense), any other role when the admin switched it on.
 *
 * @param roleCode  - The user's role.
 * @param requested - The switch as sent.
 * @returns The effective value.
 */
export function receivesVisitors(roleCode: string, requested: boolean): boolean {
  return roleCode === RoleCode.HOST || requested;
}

/** The sign-in columns of a user. */
export interface LoginColumns {
  email: string | null;
  phone: string | null;
  passwordHash: string | null;
}

/**
 * @param user - Sign-in columns.
 * @returns True when the user can sign in: a password and an identifier (email or mobile).
 */
export function canSignIn(user: LoginColumns): boolean {
  return Boolean(user.passwordHash && (user.email || user.phone));
}

/** Result of {@link planPasswordLogin}. */
export interface PasswordPlan {
  /** The hash to store: cleared when no identifier is left. */
  passwordHash: string | null;
  /** True when the user could sign in before and cannot now (their sessions are revoked). */
  loginRemoved: boolean;
}

/**
 * What an update of email / mobile does to the password. When neither identifier is left, the
 * now-unusable hash is cleared too, so adding an email later does not silently revive an old
 * password.
 *
 * @param current - The stored columns.
 * @param next    - Email and mobile after the update (null = removed).
 * @returns The hash to store and whether sign-in was lost.
 */
export function planPasswordLogin(
  current: LoginColumns,
  next: { email: string | null; phone: string | null },
): PasswordPlan {
  const passwordHash = next.email || next.phone ? current.passwordHash : null;
  return {
    passwordHash,
    loginRemoved: canSignIn(current) && !canSignIn({ ...next, passwordHash }),
  };
}

/**
 * Personal-data fields of the snapshots below: diffed as `"[changed]"`, never with their value.
 * `sites` is the id list: not personal, but only the count is recorded (`siteCount`).
 */
export const USER_REDACTED_FIELDS: readonly string[] = ['name', 'email', 'phone', 'sites'];
/** Personal-data fields of the host-record snapshot. */
export const EMPLOYEE_REDACTED_FIELDS: readonly string[] = ['name', 'email', 'phone', 'department'];

/** What a user snapshot is built from. */
export interface UserSnapshotSource extends LoginColumns {
  name: string;
  employeeCode: string | null;
  roleCode: string;
  siteIds: readonly string[];
  isActive: boolean;
  /** Linked host record; an organisation id, recorded as is. */
  employeeId?: string | null;
}

/**
 * The audit view of a user, for `diff(before, after, { redact: USER_REDACTED_FIELDS })`. The
 * flag name avoids ending in "password" on purpose: the audit redaction masks any key ending in
 * it, and a yes/no flag is safe to record.
 *
 * @param u - The user.
 * @returns A flat object (no hash).
 */
export function userAuditSnapshot(u: UserSnapshotSource): Record<string, unknown> {
  return {
    name: u.name,
    email: u.email,
    phone: u.phone,
    employeeCode: u.employeeCode,
    roleCode: u.roleCode,
    sites: [...u.siteIds].sort().join(','),
    siteCount: u.siteIds.length,
    isActive: u.isActive,
    signInEnabled: canSignIn(u),
    linkedEmployeeId: u.employeeId ?? null,
  };
}

/** What a host-record snapshot is built from. */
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
 * The audit view of a host record, for `diff(before, after, { redact: EMPLOYEE_REDACTED_FIELDS })`.
 * The code, site id and manager id are organisation identifiers, not personal values.
 *
 * @param e - The host record.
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
 * @param employeeId - The host record being edited.
 * @param managerId  - The proposed manager.
 * @param managerOf  - Current manager of every host record of the tenant (id → manager id).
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
 * The sites of a host's user after the CSV import moved the host record to another site: a
 * HOST user works at exactly the record's site; another role keeps its other sites, with the
 * old home site replaced by the new one.
 *
 * @param roleCode  - The user's role.
 * @param siteIds   - The user's sites now.
 * @param oldSiteId - The home site before the change.
 * @param newSiteId - The home site after the change.
 * @returns The user's sites after the change.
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
 * The employee code of a host created without one (the code is an optional HR code since
 * ADR-041, but `employees.code` is required and unique). Derived from the record's id, so it is
 * stable and practically unique; the caller still checks it is free.
 *
 * @param employeeId - The new host record's id (UUID v7: the random tail is used).
 * @param length     - Hex characters of the id to use (8; longer on a clash).
 * @returns e.g. `H-3F9A12C4`.
 */
export function generatedEmployeeCode(employeeId: string, length = 8): string {
  const hex = employeeId.replace(/-/g, '');
  return `H-${hex.slice(hex.length - length).toUpperCase()}`;
}

/**
 * @param ids - Ids, possibly repeated.
 * @returns The distinct ids in first-seen order.
 */
export function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
