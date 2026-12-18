/**
 * @file staff-users.service.ts
 * @module admin-users
 *
 * Staff logins (guards, security, admins, auditors) for the admin Users screen (ADR-025,
 * contracts/admin-users.ts, permission `user.manage`). Hosts are not staff here: users with the
 * HOST role get their login from the employee screen, and SUPER_ADMIN (the Vedra Tech
 * operator) is invisible to tenant admins; both answer 404 USER_NOT_FOUND on these routes.
 *
 * Every write runs in one tenant-scoped transaction with its `ADMIN.*` audit record (and
 * `AUTH.SESSION_REVOKED` when sessions end). Audit `changes` come from `staffAuditSnapshot`:
 * field names plus non-personal values (role code, site count, active flag, login-method
 * flags); names, emails and phones appear only as `"[changed]"`, secrets never.
 *
 * Secrets: argon2id with the auth module's parameters (PasswordHasher), hashed before the
 * transaction opens so the slow hash does not hold the audit chain lock. A password/PIN reset
 * or a deactivation revokes the user's sessions (AuthService.revokeUserSessions), which also
 * kills their live access tokens. An admin acting on their own account keeps the session they
 * are using.
 *
 * "Also a host": `employeeId` links a staff login to an employee record of the tenant (one
 * login per employee, `users.employee_id` is unique), so an admin or any staff user can be a
 * host, receive approvals and invite visitors. `canApprove` tells the UI whether the role can
 * actually decide approvals.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AdminPeopleErrorCode,
  type CreateStaffUser,
  type RoleOption,
  type SiteOption,
  type StaffUser,
  type StaffUserQuery,
  type UpdateStaffUser,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ConfigService } from '../config/config.service.js';
import { PasswordHasher } from '../auth/credentials.js';
import { isLocked } from '../auth/lockout.js';
import { userAuditLabel } from '../users/users.service.js';
import {
  assertAssignableRole,
  assertEmailFree,
  assertEmployeeCodeFree,
  assertSitesExist,
  cannotModifySelf,
  concurrentSaveConflict,
  isUniqueViolation,
} from './people-checks.js';
import {
  NON_ASSIGNABLE_ROLE_CODES,
  STAFF_REDACTED_FIELDS,
  planLoginMethods,
  staffAuditSnapshot,
} from './people-rules.js';

/** Relations loaded with a staff user. */
const STAFF_INCLUDE = {
  role: {
    select: {
      id: true,
      code: true,
      name: true,
      // Only the one grant `canApprove` needs, not the whole permission list.
      permissions: { where: { permission: 'approval.decide' }, select: { permission: true } },
    },
  },
  employee: { select: { id: true, code: true, name: true } },
} as const;

/** A user row with role and employee link. */
export type StaffRow = Prisma.UserGetPayload<{ include: typeof STAFF_INCLUDE }>;

/** Only staff: HOST and SUPER_ADMIN users are managed elsewhere (see the file header). */
const STAFF_WHERE: Prisma.UserWhereInput = {
  role: { code: { notIn: [...NON_ASSIGNABLE_ROLE_CODES] } },
};

/** Safety cap of the unpaginated admin list (the contract has no cursor yet). */
const LIST_LIMIT = 500;

/**
 * Maps a user row to the `StaffUser` contract. Never copies a hash, only whether one is set.
 *
 * @param row   - User with relations.
 * @param sites - All sites of the tenant by id (`site_ids` has no FK; unknown ids are skipped).
 * @param now   - For the lock flag.
 * @returns The contract shape.
 */
export function toStaffUser(
  row: StaffRow,
  sites: ReadonlyMap<string, SiteOption>,
  now: Date,
): StaffUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    employeeCode: row.employeeCode,
    role: { id: row.role.id, code: row.role.code, name: row.role.name },
    sites: row.siteIds.flatMap((id) => {
      const site = sites.get(id);
      return site ? [site] : [];
    }),
    isActive: row.isActive,
    hasPassword: row.passwordHash !== null,
    hasPin: row.pinHash !== null,
    isLocked: isLocked(row.lockedUntil, now),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    employee: row.employee,
    canApprove: row.role.permissions.length > 0,
    createdAt: row.createdAt.toISOString(),
  };
}

function userNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    AdminPeopleErrorCode.USER_NOT_FOUND,
    'This user no longer exists.',
  );
}

/** Staff user administration. */
@Injectable()
export class StaffUsersService {
  /**
   * @param db     - Tenant-scoped Prisma client.
   * @param audit  - Audit writer.
   * @param hasher - argon2id hashing (auth module parameters).
   * @param auth   - Session revocation.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly hasher: PasswordHasher,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Applies the tenant's password length (`auth.password.minLength`, ≥ 10) on top of the
   * schema's fixed floor (NewPasswordSchema: 10+, a letter and a digit).
   *
   * @throws ValidationFailedException on `password`.
   */
  private async assertPasswordPolicy(password: string): Promise<void> {
    const min = await this.config.resolve('auth.password.minLength', {});
    if (password.length < min) {
      throw new ValidationFailedException([{ path: 'password', message: `At least ${min} characters` }]);
    }
  }

  /**
   * `GET /admin/users`.
   *
   * @param query - `search` (name, email, employee code), `roleId`, `active`.
   * @returns Staff users by name (at most 500).
   */
  async list(query: StaffUserQuery): Promise<StaffUser[]> {
    const q = query.search?.trim();
    const where: Prisma.UserWhereInput = {
      ...STAFF_WHERE,
      ...(query.roleId ? { roleId: query.roleId } : {}),
      ...(query.active ? { isActive: query.active === 'true' } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { email: { contains: q, mode: 'insensitive' } },
              { employeeCode: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, sites] = await Promise.all([
      this.db.client.user.findMany({
        where,
        include: STAFF_INCLUDE,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: LIST_LIMIT,
      }),
      this.siteMap(),
    ]);
    const now = new Date();
    return rows.map((r) => toStaffUser(r, sites, now));
  }

  /**
   * @param id - User id.
   * @returns The staff user.
   * @throws AppException 404 USER_NOT_FOUND.
   */
  async get(id: string): Promise<StaffUser> {
    const [row, sites] = await Promise.all([
      this.db.client.user.findFirst({ where: { id, ...STAFF_WHERE }, include: STAFF_INCLUDE }),
      this.siteMap(),
    ]);
    if (!row) throw userNotFound();
    return toStaffUser(row, sites, new Date());
  }

  /**
   * `POST /admin/users`.
   *
   * @param body - Validated body (has at least one login method).
   * @returns The new user.
   * @throws 400 ROLE_NOT_ASSIGNABLE / SITE_NOT_FOUND, 409 EMAIL_TAKEN / EMPLOYEE_CODE_TAKEN,
   *         404 EMPLOYEE_NOT_FOUND, 409 EMPLOYEE_INACTIVE / EMPLOYEE_ALREADY_LINKED.
   * @sideeffect Audit `ADMIN.USER_CREATED`.
   */
  async create(body: CreateStaffUser): Promise<StaffUser> {
    if (body.password) await this.assertPasswordPolicy(body.password);
    const [passwordHash, pinHash] = await Promise.all([
      body.password ? this.hasher.hash(body.password) : null,
      body.pin ? this.hasher.hash(body.pin) : null,
    ]);
    const tenantId = RequestContext.requireTenantId();
    const id = uuidv7();
    await this.inTransaction(async (tx) => {
      const role = await assertAssignableRole(tx, body.roleId);
      const siteIds = await assertSitesExist(tx, body.siteIds);
      if (body.email) await assertEmailFree(tx, body.email);
      const employeeId = body.employeeId ? await assertEmployeeLinkable(tx, body.employeeId) : null;
      if (body.employeeCode) {
        // The linked employee's own code is not a clash (an admin may sign in with it by PIN).
        await assertEmployeeCodeFree(tx, body.employeeCode, { employeeId });
      }
      const data = {
        name: body.name,
        email: body.email ?? null,
        phone: body.phone ?? null,
        employeeCode: body.employeeCode ?? null,
        passwordHash,
        pinHash,
        siteIds,
        isActive: true,
        employeeId,
      };
      await tx.user.create({ data: { id, tenantId, roleId: role.id, ...data } });
      await this.audit.record(tx, {
        action: 'ADMIN.USER_CREATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel({ employeeCode: data.employeeCode, role }),
        changes: diff(null, staffAuditSnapshot({ ...data, roleCode: role.code }), {
          redact: STAFF_REDACTED_FIELDS,
        }),
      });
    });
    return this.get(id);
  }

  /**
   * `PUT /admin/users/:id`: profile, role and sites (full replacement; an omitted email,
   * phone or code is removed). Removing the email (or code) also removes the password (or
   * PIN) login and ends the user's sessions.
   *
   * @param id   - User id.
   * @param body - Validated body.
   * @returns The updated user.
   * `employeeId` omitted keeps the host link, null removes it.
   * @throws 404 USER_NOT_FOUND, 409 CANNOT_MODIFY_SELF (own role), 400 ROLE_NOT_ASSIGNABLE /
   *         SITE_NOT_FOUND / LOGIN_METHOD_REQUIRED, 409 EMAIL_TAKEN / EMPLOYEE_CODE_TAKEN,
   *         404 EMPLOYEE_NOT_FOUND, 409 EMPLOYEE_INACTIVE / EMPLOYEE_ALREADY_LINKED.
   * @sideeffect Audit `ADMIN.USER_UPDATED` (nothing when nothing changed).
   */
  async update(id: string, body: UpdateStaffUser): Promise<StaffUser> {
    const principal = requirePrincipal();
    await this.inTransaction(async (tx) => {
      const current = await this.loadStaff(tx, id);
      if (body.roleId !== current.roleId && id === principal.userId) {
        throw cannotModifySelf('change the role of');
      }
      const role =
        body.roleId === current.roleId ? current.role : await assertAssignableRole(tx, body.roleId);
      const siteIds = await assertSitesExist(tx, body.siteIds);
      const email = body.email ?? null;
      const employeeCode = body.employeeCode ?? null;
      // Omitted = keep the current link: screens that predate "Also a host" send no employeeId,
      // and saving a profile there must not silently unlink the user. null = unlink.
      let employeeId = current.employeeId;
      if (body.employeeId !== undefined && body.employeeId !== current.employeeId) {
        employeeId = body.employeeId ? await assertEmployeeLinkable(tx, body.employeeId, id) : null;
      }
      if (email && email !== current.email) await assertEmailFree(tx, email, id);
      if (employeeCode && (employeeCode !== current.employeeCode || employeeId !== current.employeeId)) {
        await assertEmployeeCodeFree(tx, employeeCode, { userId: id, employeeId });
      }
      const plan = planLoginMethods(current, { email, employeeCode });
      if (!plan.passwordLogin && !plan.pinLogin) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          AdminPeopleErrorCode.LOGIN_METHOD_REQUIRED,
          'Keep the email (for the password) or the employee code (for the PIN), or the user cannot sign in.',
        );
      }
      const next = {
        name: body.name,
        email,
        phone: body.phone ?? null,
        employeeCode,
        passwordHash: plan.passwordHash,
        pinHash: plan.pinHash,
        siteIds,
        employeeId,
      };
      const changes = diff(
        staffAuditSnapshot({ ...current, roleCode: current.role.code }),
        staffAuditSnapshot({ ...next, roleCode: role.code, isActive: current.isActive }),
        { redact: STAFF_REDACTED_FIELDS },
      );
      if (changes.length === 0) return;
      await tx.user.update({ where: { id }, data: { ...next, roleId: role.id } });
      if (plan.methodRemoved) {
        await this.auth.revokeUserSessions(tx, id, 'LOGIN_METHOD_REMOVED', keepOwn(id));
      }
      await this.audit.record(tx, {
        action: 'ADMIN.USER_UPDATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel({ employeeCode, role }),
        changes,
      });
    });
    return this.get(id);
  }

  /**
   * `POST /admin/users/:id/password`. Also clears a lockout: the admin just gave the user a
   * known password, so making them wait out the lock would only cost a second call.
   *
   * @param id       - User id.
   * @param password - New password (schema floor + `auth.password.minLength`).
   * @throws 404 USER_NOT_FOUND, 400 PASSWORD_NEEDS_EMAIL.
   * @sideeffect Audit `ADMIN.USER_PASSWORD_RESET`; sessions revoked (`AUTH.SESSION_REVOKED`).
   */
  async resetPassword(id: string, password: string): Promise<void> {
    await this.assertPasswordPolicy(password);
    const hash = await this.hasher.hash(password);
    await this.inTransaction(async (tx) => {
      const current = await this.loadStaff(tx, id);
      if (!current.email) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          AdminPeopleErrorCode.PASSWORD_NEEDS_EMAIL,
          'Add an email to this user first: the password is used with the email.',
        );
      }
      await this.storeSecret(tx, current, 'password', hash);
    });
  }

  /**
   * `POST /admin/users/:id/pin`. Clears a lockout like {@link resetPassword}.
   *
   * @param id  - User id.
   * @param pin - New PIN (4–8 digits).
   * @throws 404 USER_NOT_FOUND, 400 PIN_NEEDS_EMPLOYEE_CODE.
   * @sideeffect Audit `ADMIN.USER_PIN_RESET`; sessions revoked.
   */
  async resetPin(id: string, pin: string): Promise<void> {
    const hash = await this.hasher.hash(pin);
    await this.inTransaction(async (tx) => {
      const current = await this.loadStaff(tx, id);
      if (!current.employeeCode) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          AdminPeopleErrorCode.PIN_NEEDS_EMPLOYEE_CODE,
          'Add an employee code to this user first: the PIN is used with the code.',
        );
      }
      await this.storeSecret(tx, current, 'pin', hash);
    });
  }

  /**
   * `POST /admin/users/:id/status`. Deactivating ends every session of the user at once.
   * Setting the current state again is a no-op (no write, no audit record).
   *
   * @param id       - User id.
   * @param isActive - Target state.
   * @returns The user.
   * @throws 404 USER_NOT_FOUND, 409 CANNOT_MODIFY_SELF (own deactivation).
   * @sideeffect Audit `ADMIN.USER_DEACTIVATED` / `ADMIN.USER_REACTIVATED`.
   */
  async setActive(id: string, isActive: boolean): Promise<StaffUser> {
    if (!isActive && id === requirePrincipal().userId) throw cannotModifySelf('deactivate');
    await this.db.client.$transaction(async (tx) => {
      const current = await this.loadStaff(tx, id);
      if (current.isActive === isActive) return;
      await tx.user.update({ where: { id }, data: { isActive } });
      if (!isActive) await this.auth.revokeUserSessions(tx, id, 'USER_DEACTIVATED');
      await this.audit.record(tx, {
        action: isActive ? 'ADMIN.USER_REACTIVATED' : 'ADMIN.USER_DEACTIVATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel(current),
        changes: diff({ isActive: current.isActive }, { isActive }),
      });
    });
    return this.get(id);
  }

  /**
   * `POST /admin/users/:id/unlock`: clears the failed-login counter and the lockout.
   *
   * @param id - User id.
   * @throws 404 USER_NOT_FOUND.
   * @sideeffect Audit `ADMIN.USER_UNLOCKED` (also when the account was not locked: the admin
   *             action itself is worth recording).
   */
  async unlock(id: string): Promise<void> {
    await this.db.client.$transaction(async (tx) => {
      const current = await this.loadStaff(tx, id);
      await tx.user.update({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null } });
      await this.audit.record(tx, {
        action: 'ADMIN.USER_UNLOCKED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel(current),
        changes: diff(
          {
            locked: isLocked(current.lockedUntil, new Date()),
            failedLogins: current.failedLoginCount,
          },
          { locked: false, failedLogins: 0 },
        ),
      });
    });
  }

  /** @returns Roles a tenant admin may assign (`GET /admin/roles`), by name. */
  async assignableRoles(): Promise<RoleOption[]> {
    return this.db.client.role.findMany({
      where: { code: { notIn: [...NON_ASSIGNABLE_ROLE_CODES] } },
      select: { id: true, code: true, name: true, description: true },
      orderBy: { name: 'asc' },
    });
  }

  /** @returns Active sites of the tenant (`GET /admin/sites`), by name. */
  async activeSites(): Promise<SiteOption[]> {
    return this.db.client.site.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /** Stores a new password or PIN hash, clears the lockout, revokes sessions and audits. */
  private async storeSecret(
    tx: TenantTx,
    current: StaffRow,
    kind: 'password' | 'pin',
    hash: string,
  ): Promise<void> {
    const column = kind === 'password' ? 'passwordHash' : 'pinHash';
    await tx.user.update({
      where: { id: current.id },
      data: { [column]: hash, failedLoginCount: 0, lockedUntil: null },
    });
    const reason = kind === 'password' ? 'PASSWORD_RESET' : 'PIN_RESET';
    const sessionsRevoked = await this.auth.revokeUserSessions(
      tx,
      current.id,
      reason,
      keepOwn(current.id),
    );
    await this.audit.record(tx, {
      action: kind === 'password' ? 'ADMIN.USER_PASSWORD_RESET' : 'ADMIN.USER_PIN_RESET',
      entity: 'User',
      entityId: current.id,
      entityLabel: userAuditLabel(current),
      // Only "was reset": both sides are masked to "[redacted]" (secret field name).
      changes: diff({ [kind]: current[column] ? 'previous' : null }, { [kind]: 'new' }),
      meta: { sessionsRevoked, unlocked: isLocked(current.lockedUntil, new Date()) },
    });
  }

  /**
   * @returns The staff user inside the transaction.
   * @throws AppException 404 USER_NOT_FOUND (also for HOST / SUPER_ADMIN users).
   */
  private async loadStaff(tx: TenantTx, id: string): Promise<StaffRow> {
    const row = await tx.user.findFirst({ where: { id, ...STAFF_WHERE }, include: STAFF_INCLUDE });
    if (!row) throw userNotFound();
    return row;
  }

  /** Runs a write transaction, turning a unique-index race into 409 CONFLICT. */
  private async inTransaction(work: (tx: TenantTx) => Promise<void>): Promise<void> {
    try {
      await this.db.client.$transaction(work);
    } catch (err) {
      if (isUniqueViolation(err)) throw concurrentSaveConflict();
      throw err;
    }
  }

  private async siteMap(): Promise<Map<string, SiteOption>> {
    const sites = await this.db.client.site.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
    return new Map(sites.map((s) => [s.id, s]));
  }
}

/**
 * Checks that an employee can be linked to a staff login ("Also a host"): it exists in the
 * request's tenant (the scoped client filters by tenant, so another tenant's id is simply not
 * found), is active, and no other login is linked to it.
 *
 * @param tx         - Transaction.
 * @param employeeId - Employee to link.
 * @param userId     - The user being edited (its own current link is not a clash).
 * @returns The employee id.
 * @throws 404 EMPLOYEE_NOT_FOUND, 409 EMPLOYEE_INACTIVE / EMPLOYEE_ALREADY_LINKED.
 */
async function assertEmployeeLinkable(
  tx: TenantTx,
  employeeId: string,
  userId?: string,
): Promise<string> {
  const employee = await tx.employee.findFirst({
    where: { id: employeeId },
    select: { id: true, isActive: true },
  });
  if (!employee) {
    throw new AppException(
      HttpStatus.NOT_FOUND,
      AdminPeopleErrorCode.EMPLOYEE_NOT_FOUND,
      'This employee no longer exists. Choose another employee.',
    );
  }
  if (!employee.isActive) {
    throw new AppException(
      HttpStatus.CONFLICT,
      AdminPeopleErrorCode.EMPLOYEE_INACTIVE,
      'This employee is inactive. Reactivate the employee first.',
    );
  }
  const linked = await tx.user.findFirst({
    where: { employeeId, ...(userId ? { id: { not: userId } } : {}) },
    select: { id: true },
  });
  if (linked) {
    // No details: the other login may be a host PIN login that this screen does not list.
    throw new AppException(
      HttpStatus.CONFLICT,
      AdminPeopleErrorCode.EMPLOYEE_ALREADY_LINKED,
      'This employee already has a sign-in. Remove that link first, or choose another employee.',
    );
  }
  return employee.id;
}

/**
 * Session revocation options for an admin acting on `userId`: their own current session is
 * kept, so resetting your own password doesn't sign you out of the screen you did it on.
 *
 * @param userId - The user whose sessions are revoked.
 * @returns `{ keepSessionId }` for the own account, else `{}`.
 */
export function keepOwn(userId: string): { keepSessionId?: string } {
  const principal = RequestContext.current()?.principal;
  return principal && principal.userId === userId ? { keepSessionId: principal.sessionId } : {};
}
