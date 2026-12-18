/**
 * @file people-checks.ts
 * @module admin-users
 *
 * Database checks of people administration (ADR-025, ADR-041), shared by the Users screen and
 * the CSV import. Each runs inside the caller's tenant-scoped transaction, so the check and the
 * write see the same data, and throws the contract's error code (`AdminPeopleErrorCode` in
 * contracts/admin-users.ts):
 *   - sites must be sites of the tenant (400 SITE_NOT_FOUND; `users.site_ids` has no FK);
 *   - a role must exist and be assignable (400 ROLE_NOT_ASSIGNABLE: unknown or SUPER_ADMIN);
 *   - an email and a mobile are sign-in identifiers, unique among the tenant's users
 *     (409 EMAIL_TAKEN / PHONE_TAKEN);
 *   - an employee code is one namespace across users AND host records (409 EMPLOYEE_CODE_TAKEN):
 *     a host user carries its record's code.
 * The unique indexes stay the last line of defence: a race between two admins ends in a P2002
 * that the services turn into 409 CONFLICT.
 */
import { HttpStatus } from '@nestjs/common';
import { AdminPeopleErrorCode, ErrorCode, RoleCode } from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { AppException } from '../../common/errors/app.exception.js';
import type { TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { distinct, isAssignableRoleCode } from './people-rules.js';

/**
 * @param siteIds - Requested site ids.
 * @param tx      - Transaction.
 * @returns The distinct ids, all existing sites of the tenant.
 * @throws AppException 400 SITE_NOT_FOUND.
 */
export async function assertSitesExist(
  tx: TenantTx,
  siteIds: readonly string[],
): Promise<string[]> {
  const ids = distinct(siteIds);
  const found = await tx.site.count({ where: { id: { in: ids } } });
  if (found !== ids.length) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      AdminPeopleErrorCode.SITE_NOT_FOUND,
      'One of the chosen sites does not exist. Reload the page and choose again.',
    );
  }
  return ids;
}

/**
 * @param tx     - Transaction.
 * @param roleId - Requested role.
 * @returns The role.
 * @throws AppException 400 ROLE_NOT_ASSIGNABLE for an unknown role or SUPER_ADMIN.
 */
export async function assertAssignableRole(
  tx: TenantTx,
  roleId: string,
): Promise<{ id: string; code: string; name: string }> {
  const role = await tx.role.findFirst({
    where: { id: roleId },
    select: { id: true, code: true, name: true },
  });
  if (!role || !isAssignableRoleCode(role.code)) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      AdminPeopleErrorCode.ROLE_NOT_ASSIGNABLE,
      'This role cannot be given here.',
    );
  }
  return role;
}

/**
 * @param tx            - Transaction.
 * @param email         - Lower-cased email.
 * @param exceptUserId  - The user being edited (may keep their own email).
 * @throws AppException 409 EMAIL_TAKEN.
 */
export async function assertEmailFree(
  tx: TenantTx,
  email: string,
  exceptUserId?: string,
): Promise<void> {
  const other = await tx.user.findFirst({
    where: { email, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
    select: { id: true },
  });
  if (other) {
    throw new AppException(
      HttpStatus.CONFLICT,
      AdminPeopleErrorCode.EMAIL_TAKEN,
      'Another account already uses this email.',
    );
  }
}

/**
 * @param tx           - Transaction.
 * @param phone        - Normalised mobile (10 digits).
 * @param exceptUserId - The user being edited (may keep their own mobile).
 * @throws AppException 409 PHONE_TAKEN.
 */
export async function assertPhoneFree(
  tx: TenantTx,
  phone: string,
  exceptUserId?: string,
): Promise<void> {
  const other = await tx.user.findFirst({
    where: { phone, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
    select: { id: true },
  });
  if (other) {
    throw new AppException(
      HttpStatus.CONFLICT,
      AdminPeopleErrorCode.PHONE_TAKEN,
      'Another user already uses this mobile number.',
    );
  }
}

/**
 * @param tx      - Transaction.
 * @param code    - Upper-cased employee code.
 * @param except  - The user and/or employee being edited, and the account linked to it.
 * @throws AppException 409 EMPLOYEE_CODE_TAKEN.
 */
export async function assertEmployeeCodeFree(
  tx: TenantTx,
  code: string,
  except: { userId?: string | null; employeeId?: string | null } = {},
): Promise<void> {
  // Sequential on purpose: both run on the transaction's one connection.
  const user = await tx.user.findFirst({
    where: {
      employeeCode: code,
      ...(except.userId ? { id: { not: except.userId } } : {}),
      // The host record's own user carries the record's code by design. Spelled with an
      // explicit null branch: `employeeId: { not: x }` alone is `<> x` in SQL, which drops the
      // NULL rows (unlinked users) that must still count as taken.
      ...(except.employeeId
        ? { OR: [{ employeeId: null }, { employeeId: { not: except.employeeId } }] }
        : {}),
    },
    select: { id: true },
  });
  const employee = await tx.employee.findFirst({
    where: { code, ...(except.employeeId ? { id: { not: except.employeeId } } : {}) },
    select: { id: true },
  });
  if (user || employee) {
    throw new AppException(
      HttpStatus.CONFLICT,
      AdminPeopleErrorCode.EMPLOYEE_CODE_TAKEN,
      'This employee code is already in use.',
    );
  }
}

/**
 * The tenant's HOST role, the default role of imported hosts.
 *
 * @param tx - Transaction.
 * @returns Its id and code.
 * @throws AppException 409 CONFLICT when the tenant has no HOST role (setup problem).
 */
export async function hostRole(tx: TenantTx): Promise<{ id: string; code: string }> {
  const role = await tx.role.findFirst({
    where: { code: RoleCode.HOST },
    select: { id: true, code: true },
  });
  if (!role) {
    throw new AppException(
      HttpStatus.CONFLICT,
      ErrorCode.CONFLICT,
      'This organisation has no Host role, so hosts cannot be imported yet.',
    );
  }
  return role;
}

/**
 * @param err - Anything thrown by a transaction.
 * @returns True for a unique-constraint violation (a concurrent save won the race).
 */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** 409 CONFLICT for a {@link isUniqueViolation} race. */
export function concurrentSaveConflict(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    ErrorCode.CONFLICT,
    'Another user was saved with the same email, mobile or code a moment ago. Reload and try again.',
  );
}

/**
 * @param what - e.g. `deactivate` or `change the role of`.
 * @returns 409 CANNOT_MODIFY_SELF.
 */
export function cannotModifySelf(what: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    AdminPeopleErrorCode.CANNOT_MODIFY_SELF,
    `You cannot ${what} your own account. Ask another administrator.`,
  );
}
