/**
 * @file users-admin.service.ts
 * @module admin-users
 *
 * The admin Users screen (ADR-041, contracts/admin-users.ts, permission `user.manage`): ONE list
 * of everybody who can sign in or receive visitors, replacing the separate staff and employee
 * screens of ADR-025. SUPER_ADMIN users (the Vedra Tech operator) are invisible to tenant admins
 * and answer 404 USER_NOT_FOUND here.
 *
 * Sign-in: email OR mobile + password. Both identifiers are unique per tenant (409 EMAIL_TAKEN /
 * PHONE_TAKEN, backed by unique indexes). Removing the last identifier also clears the password
 * and ends the user's sessions.
 *
 * "Receives visitors": a host is a user with an ACTIVE linked `employees` row, the host
 * directory that visits, approvals and invites reference. This service keeps that row in step
 * with the user in the same transaction: created or updated (name, employee code, phone, email,
 * department, home site, manager) when the switch is on; deactivated, never deleted, when it is
 * off (visits reference it). The HOST role always receives visitors. The employee code is an
 * optional HR code; one is made up when none is given (people-rules `generatedEmployeeCode`),
 * and `users.employee_code` mirrors it for audit labels only (it is no login, ADR-041).
 *
 * Every write runs in one tenant-scoped transaction with its `ADMIN.*` audit records
 * (`ADMIN.USER_*` for the user, `ADMIN.EMPLOYEE_*` for the host record, `AUTH.SESSION_REVOKED`
 * when sessions end). Audit `changes` hold field names plus non-personal values (role code, site
 * count, active flag, sign-in flag); names, emails and phones appear only as `"[changed]"`.
 *
 * No escalation (same rule as the roles editor, ADR-027): `user.manage` alone does not let a
 * custom role give, or change a user who has, a role with permissions the caller lacks (403
 * CANNOT_GRANT_PERMISSION), nor add sites to the caller's own account (403 FORBIDDEN); both are
 * recorded as denied `SECURITY.PERMISSION_DENIED`. ADMIN is not limited. The last active ADMIN
 * can be neither demoted nor deactivated (409 LAST_ACTIVE_ADMIN).
 *
 * Secrets: argon2id with the auth module's parameters (PasswordHasher), hashed before the
 * transaction opens so the slow hash does not hold the audit chain lock. A password reset or a
 * deactivation revokes the user's sessions; an admin acting on their own account keeps the
 * session they are using.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AdminPeopleErrorCode,
  type AdminUser,
  type AdminUserQuery,
  type CreateAdminUser,
  ErrorCode,
  RoleCode,
  type RoleOption,
  type SiteOption,
  type UpdateAdminUser,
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
import { PasswordHasher } from '../auth/credentials.js';
import { isLocked } from '../auth/lockout.js';
import { ConfigService } from '../config/config.service.js';
import { userAuditLabel } from '../users/users.service.js';
import {
  EscalationDenied,
  assertAssignableRole,
  assertEmailFree,
  assertEmployeeCodeFree,
  assertNotLastAdmin,
  assertPhoneFree,
  assertRoleWithinReach,
  assertSitesExist,
  cannotModifySelf,
  concurrentSaveConflict,
  isUniqueViolation,
} from './people-checks.js';
import {
  EMPLOYEE_REDACTED_FIELDS,
  NON_ASSIGNABLE_ROLE_CODES,
  USER_REDACTED_FIELDS,
  employeeAuditSnapshot,
  generatedEmployeeCode,
  planPasswordLogin,
  receivesVisitors,
  userAuditSnapshot,
  widensOwnSites,
  wouldCreateManagerCycle,
} from './people-rules.js';

/** Relations loaded with a user. */
const USER_INCLUDE = {
  role: {
    select: {
      id: true,
      code: true,
      name: true,
      // Only the one grant `canApprove` needs, not the whole permission list.
      permissions: { where: { permission: 'approval.decide' }, select: { permission: true } },
    },
  },
  employee: {
    include: {
      site: { select: { id: true, code: true, name: true } },
      manager: { select: { id: true, code: true, name: true } },
    },
  },
} as const;

/** A user row with role and host record. */
export type UserRow = Prisma.UserGetPayload<{ include: typeof USER_INCLUDE }>;

/** The host record of a user row. */
type HostRow = NonNullable<UserRow['employee']>;

/** Users a tenant admin sees (see the file header). */
const VISIBLE_WHERE: Prisma.UserWhereInput = {
  role: { code: { notIn: [...NON_ASSIGNABLE_ROLE_CODES] } },
};

/** Safety cap of the unpaginated admin list (the contract has no cursor yet). */
const LIST_LIMIT = 500;

/** The host fields of a create/update body, after the switch was resolved. */
interface HostInput {
  name: string;
  email: string | null;
  phone: string | null;
  employeeCode?: string;
  homeSiteId: string;
  department: string | null;
  managerId: string | null;
}

/**
 * Maps a user row to the `AdminUser` contract. Never copies a hash, only whether one is set.
 *
 * @param row   - User with relations.
 * @param sites - All sites of the tenant by id (`site_ids` has no FK; unknown ids are skipped).
 * @param now   - For the lock flag.
 * @returns The contract shape.
 */
export function toAdminUser(
  row: UserRow,
  sites: ReadonlyMap<string, SiteOption>,
  now: Date,
): AdminUser {
  const host = row.employee;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    employeeCode: host?.code ?? row.employeeCode,
    role: { id: row.role.id, code: row.role.code, name: row.role.name },
    sites: row.siteIds.flatMap((id) => {
      const site = sites.get(id);
      return site ? [site] : [];
    }),
    isActive: row.isActive,
    hasPassword: row.passwordHash !== null,
    isLocked: isLocked(row.lockedUntil, now),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    receivesVisitors: host?.isActive ?? false,
    employeeId: host?.id ?? null,
    homeSite: host?.site ?? null,
    department: host?.department ?? null,
    manager: host?.manager ?? null,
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

function managerNotFound(): AppException {
  return new AppException(
    HttpStatus.BAD_REQUEST,
    AdminPeopleErrorCode.MANAGER_NOT_FOUND,
    'Choose another manager: this one does not exist or is the user themself.',
  );
}

/** The user snapshot of a row (its role code is part of the row). */
function rowSnapshot(row: UserRow): Record<string, unknown> {
  return userAuditSnapshot({ ...row, roleCode: row.role.code });
}

/** User administration. */
@Injectable()
export class UsersAdminService {
  /**
   * @param db     - Tenant-scoped Prisma client.
   * @param audit  - Audit writer.
   * @param hasher - argon2id hashing (auth module parameters).
   * @param auth   - Session revocation.
   * @param config - `auth.password.minLength`.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly hasher: PasswordHasher,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  /**
   * `GET /admin/users`.
   *
   * @param query - `search` (name, email, mobile, employee code), `roleId`, `active`,
   *                `receivesVisitors`.
   * @returns Users by name (at most 500).
   */
  async list(query: AdminUserQuery): Promise<AdminUser[]> {
    const q = query.search?.trim();
    const and: Prisma.UserWhereInput[] = [VISIBLE_WHERE];
    if (query.roleId) and.push({ roleId: query.roleId });
    if (query.active) and.push({ isActive: query.active === 'true' });
    if (query.receivesVisitors === 'true') and.push({ employee: { isActive: true } });
    if (query.receivesVisitors === 'false') {
      and.push({ OR: [{ employeeId: null }, { employee: { isActive: false } }] });
    }
    if (q) {
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q } },
          { employeeCode: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    const [rows, sites] = await Promise.all([
      this.db.client.user.findMany({
        where: { AND: and },
        include: USER_INCLUDE,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: LIST_LIMIT,
      }),
      this.siteMap(),
    ]);
    const now = new Date();
    return rows.map((r) => toAdminUser(r, sites, now));
  }

  /**
   * @param id - User id.
   * @returns The user.
   * @throws AppException 404 USER_NOT_FOUND.
   */
  async get(id: string): Promise<AdminUser> {
    const [row, sites] = await Promise.all([
      this.db.client.user.findFirst({ where: { id, ...VISIBLE_WHERE }, include: USER_INCLUDE }),
      this.siteMap(),
    ]);
    if (!row) throw userNotFound();
    return toAdminUser(row, sites, new Date());
  }

  /**
   * `POST /admin/users`.
   *
   * @param body - Validated body.
   * @returns The new user.
   * @throws 400 ROLE_NOT_ASSIGNABLE / SITE_NOT_FOUND / MANAGER_NOT_FOUND / LOGIN_METHOD_REQUIRED
   *         / VALIDATION_FAILED (password policy), 403 CANNOT_GRANT_PERMISSION (role), 409 EMAIL_TAKEN / PHONE_TAKEN /
   *         EMPLOYEE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.USER_CREATED` (+ `ADMIN.EMPLOYEE_CREATED` for a host).
   */
  async create(body: CreateAdminUser): Promise<AdminUser> {
    if (body.password) await this.assertPasswordPolicy(body.password);
    const passwordHash = body.password ? await this.hasher.hash(body.password) : null;
    const tenantId = RequestContext.requireTenantId();
    const id = uuidv7();
    await this.inTransaction(async (tx) => {
      const role = await this.grantableRole(tx, body.roleId);
      const siteIds = await assertSitesExist(tx, body.siteIds);
      const email = body.email ?? null;
      const phone = body.phone ?? null;
      if (email) await assertEmailFree(tx, email);
      if (phone) await assertPhoneFree(tx, phone);
      const isHost = receivesVisitors(role.code, body.receivesVisitors);
      assertReachable(email, phone, isHost);
      // The host record first: the user row references it.
      const host = isHost
        ? await this.saveHost(tx, id, null, hostInput(body, email, phone, siteIds))
        : null;
      const data = {
        name: body.name,
        email,
        phone,
        employeeCode: host?.code ?? null,
        passwordHash,
        siteIds,
        isActive: true,
        employeeId: host?.id ?? null,
      };
      await tx.user.create({ data: { id, tenantId, roleId: role.id, ...data } });
      await this.audit.record(tx, {
        action: 'ADMIN.USER_CREATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel({ employeeCode: data.employeeCode, role }),
        changes: diff(null, userAuditSnapshot({ ...data, roleCode: role.code }), {
          redact: USER_REDACTED_FIELDS,
        }),
      });
    });
    return this.get(id);
  }

  /**
   * `PUT /admin/users/:id`: profile, role, sites and host details (full replacement).
   *
   * @param id   - User id.
   * @param body - Validated body.
   * @returns The updated user.
   * @throws 404 USER_NOT_FOUND, 403 CANNOT_GRANT_PERMISSION (the user's or the new role outranks
   *         the caller) / FORBIDDEN (more sites for oneself), 409 CANNOT_MODIFY_SELF (own role) /
   *         LAST_ACTIVE_ADMIN, 400 ROLE_NOT_ASSIGNABLE / SITE_NOT_FOUND / MANAGER_NOT_FOUND / MANAGER_CYCLE / LOGIN_METHOD_REQUIRED,
   *         409 EMAIL_TAKEN / PHONE_TAKEN / EMPLOYEE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.USER_UPDATED` (nothing when nothing changed), `ADMIN.EMPLOYEE_*`
   *             for the host record, `AUTH.SESSION_REVOKED` when sign-in was lost.
   */
  async update(id: string, body: UpdateAdminUser): Promise<AdminUser> {
    const principal = requirePrincipal();
    await this.inTransaction(async (tx) => {
      const current = await this.loadManageable(tx, id);
      if (body.roleId !== current.roleId && id === principal.userId) {
        throw cannotModifySelf('change the role of');
      }
      const role =
        body.roleId === current.roleId ? current.role : await this.grantableRole(tx, body.roleId);
      if (current.isActive && isAdminRole(current.role) && !isAdminRole(role)) {
        await assertNotLastAdmin(tx, id);
      }
      const siteIds = await assertSitesExist(tx, body.siteIds);
      if (widensOwnSites(principal, id, current.siteIds, siteIds)) {
        throw new EscalationDenied(
          ErrorCode.FORBIDDEN,
          'You cannot add sites to your own account. Ask an administrator.',
          { entity: 'User', entityId: id, entityLabel: userAuditLabel(current) },
        );
      }
      const email = body.email ?? null;
      const phone = body.phone ?? null;
      if (email && email !== current.email) await assertEmailFree(tx, email, id);
      if (phone && phone !== current.phone) await assertPhoneFree(tx, phone, id);
      const isHost = receivesVisitors(role.code, body.receivesVisitors);
      assertReachable(email, phone, isHost);

      let host: { id: string; code: string } | null = current.employee;
      if (isHost) {
        host = await this.saveHost(
          tx,
          id,
          current.employee,
          hostInput(body, email, phone, siteIds),
        );
      } else if (current.employee?.isActive) {
        await this.deactivateHost(tx, current.employee);
      }

      const plan = planPasswordLogin(current, { email, phone });
      const next = {
        name: body.name,
        email,
        phone,
        employeeCode: host?.code ?? null,
        passwordHash: plan.passwordHash,
        siteIds,
        employeeId: host?.id ?? null,
      };
      const changes = diff(
        rowSnapshot(current),
        userAuditSnapshot({ ...next, roleCode: role.code, isActive: current.isActive }),
        { redact: USER_REDACTED_FIELDS },
      );
      if (changes.length === 0) return;
      await tx.user.update({ where: { id }, data: { ...next, roleId: role.id } });
      if (plan.loginRemoved) {
        await this.auth.revokeUserSessions(tx, id, 'LOGIN_METHOD_REMOVED', keepOwn(id));
      }
      await this.audit.record(tx, {
        action: 'ADMIN.USER_UPDATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel({ employeeCode: next.employeeCode, role }),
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
   * @throws 404 USER_NOT_FOUND, 403 CANNOT_GRANT_PERMISSION (the user outranks the caller),
   *         400 PASSWORD_NEEDS_EMAIL (neither email nor mobile).
   * @sideeffect Audit `ADMIN.USER_PASSWORD_RESET`; sessions revoked (`AUTH.SESSION_REVOKED`).
   */
  async resetPassword(id: string, password: string): Promise<void> {
    await this.assertPasswordPolicy(password);
    const hash = await this.hasher.hash(password);
    await this.inTransaction(async (tx) => {
      const current = await this.loadManageable(tx, id);
      if (!current.email && !current.phone) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          AdminPeopleErrorCode.PASSWORD_NEEDS_EMAIL,
          'Add an email or a mobile number first: the password is used with one of them.',
        );
      }
      await tx.user.update({
        where: { id },
        data: { passwordHash: hash, failedLoginCount: 0, lockedUntil: null },
      });
      const sessionsRevoked = await this.auth.revokeUserSessions(
        tx,
        id,
        'PASSWORD_RESET',
        keepOwn(id),
      );
      await this.audit.record(tx, {
        action: 'ADMIN.USER_PASSWORD_RESET',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel(current),
        // Only "was reset": both sides are masked to "[redacted]" (secret field name).
        changes: diff({ password: current.passwordHash ? 'previous' : null }, { password: 'new' }),
        meta: { sessionsRevoked, unlocked: isLocked(current.lockedUntil, new Date()) },
      });
    });
  }

  /**
   * `POST /admin/users/:id/status`. Deactivating ends every session of the user and takes them
   * out of the gate's host list (their host record is deactivated too). Reactivating a HOST
   * user restores their host record (the role always receives visitors); another role keeps it
   * off until an admin switches "Receives visitors" on again. Setting the current state again is
   * a no-op (no write, no audit record).
   *
   * @param id       - User id.
   * @param isActive - Target state.
   * @returns The user.
   * @throws 404 USER_NOT_FOUND, 403 CANNOT_GRANT_PERMISSION (the user outranks the caller),
   *         409 CANNOT_MODIFY_SELF (own deactivation) / LAST_ACTIVE_ADMIN.
   * @sideeffect Audit `ADMIN.USER_DEACTIVATED` / `ADMIN.USER_REACTIVATED` (+ `ADMIN.EMPLOYEE_*`).
   */
  async setActive(id: string, isActive: boolean): Promise<AdminUser> {
    if (!isActive && id === requirePrincipal().userId) throw cannotModifySelf('deactivate');
    await this.inTransaction(async (tx) => {
      const current = await this.loadManageable(tx, id);
      if (current.isActive === isActive) return;
      if (!isActive && isAdminRole(current.role)) await assertNotLastAdmin(tx, id);
      await tx.user.update({ where: { id }, data: { isActive } });
      if (!isActive) await this.auth.revokeUserSessions(tx, id, 'USER_DEACTIVATED');
      await this.audit.record(tx, {
        action: isActive ? 'ADMIN.USER_REACTIVATED' : 'ADMIN.USER_DEACTIVATED',
        entity: 'User',
        entityId: id,
        entityLabel: userAuditLabel(current),
        changes: diff({ isActive: current.isActive }, { isActive }),
      });
      const host = current.employee;
      if (host && !isActive && host.isActive) await this.deactivateHost(tx, host);
      if (host && isActive && !host.isActive && current.role.code === RoleCode.HOST) {
        await this.setHostActive(tx, host, true);
      }
    });
    return this.get(id);
  }

  /**
   * `POST /admin/users/:id/unlock`: clears the failed-login counter and the lockout.
   *
   * @param id - User id.
   * @throws 404 USER_NOT_FOUND, 403 CANNOT_GRANT_PERMISSION (the user outranks the caller).
   * @sideeffect Audit `ADMIN.USER_UNLOCKED` (also when the account was not locked: the admin
   *             action itself is worth recording).
   */
  async unlock(id: string): Promise<void> {
    await this.inTransaction(async (tx) => {
      const current = await this.loadManageable(tx, id);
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

  /** @returns Roles a tenant admin may assign (`GET /admin/roles`, HOST included), by name. */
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

  // ─── host record ─────────────────────────────────────────────────────────────────────────

  /**
   * Creates or updates (and re-activates) the host record of a user who receives visitors.
   *
   * @param tx      - Transaction.
   * @param userId  - The user (its own code is not a clash).
   * @param current - The linked record, or null to create one.
   * @param input   - Host fields from the body.
   * @returns The record's id and code.
   * @throws 409 EMPLOYEE_CODE_TAKEN, 400 MANAGER_NOT_FOUND / MANAGER_CYCLE.
   */
  private async saveHost(
    tx: TenantTx,
    userId: string,
    current: HostRow | null,
    input: HostInput,
  ): Promise<{ id: string; code: string }> {
    const id = current?.id ?? uuidv7();
    const code = input.employeeCode ?? current?.code ?? (await freeGeneratedCode(tx, id));
    if (code !== current?.code) await assertEmployeeCodeFree(tx, code, { userId, employeeId: id });
    if (input.managerId && input.managerId !== current?.managerId) {
      await assertManager(tx, id, input.managerId);
    }
    const next = {
      code,
      name: input.name,
      phone: input.phone,
      email: input.email,
      department: input.department,
      siteId: input.homeSiteId,
      managerId: input.managerId,
      isActive: true,
    };
    if (!current) {
      await tx.employee.create({
        data: { id, tenantId: RequestContext.requireTenantId(), ...next },
      });
      await this.audit.record(tx, {
        action: 'ADMIN.EMPLOYEE_CREATED',
        entity: 'Employee',
        entityId: id,
        entityLabel: `Employee ${code}`,
        changes: diff(null, employeeAuditSnapshot(next), { redact: EMPLOYEE_REDACTED_FIELDS }),
        meta: { userId },
      });
      return { id, code };
    }
    const changes = diff(employeeAuditSnapshot(current), employeeAuditSnapshot(next), {
      redact: EMPLOYEE_REDACTED_FIELDS,
    });
    if (changes.length > 0) {
      await tx.employee.update({ where: { id }, data: next });
      await this.audit.record(tx, {
        action: current.isActive ? 'ADMIN.EMPLOYEE_UPDATED' : 'ADMIN.EMPLOYEE_REACTIVATED',
        entity: 'Employee',
        entityId: id,
        entityLabel: `Employee ${code}`,
        changes,
        meta: { userId },
      });
    }
    return { id, code };
  }

  /** "Receives visitors" off: the record stays (visits reference it) but leaves the host list. */
  private deactivateHost(tx: TenantTx, host: HostRow): Promise<void> {
    return this.setHostActive(tx, host, false);
  }

  /** (De)activates a host record and records `ADMIN.EMPLOYEE_DEACTIVATED/REACTIVATED`. */
  private async setHostActive(tx: TenantTx, host: HostRow, isActive: boolean): Promise<void> {
    await tx.employee.update({ where: { id: host.id }, data: { isActive } });
    await this.audit.record(tx, {
      action: isActive ? 'ADMIN.EMPLOYEE_REACTIVATED' : 'ADMIN.EMPLOYEE_DEACTIVATED',
      entity: 'Employee',
      entityId: host.id,
      entityLabel: `Employee ${host.code}`,
      changes: diff({ isActive: host.isActive }, { isActive }),
    });
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /**
   * Applies the tenant's password length (`auth.password.minLength`, ≥ 10) on top of the
   * schema's fixed floor (NewPasswordSchema: 10+, a letter and a digit).
   *
   * @throws ValidationFailedException on `password`.
   */
  private async assertPasswordPolicy(password: string): Promise<void> {
    const min = await this.config.resolve('auth.password.minLength', {});
    if (password.length < min) {
      throw new ValidationFailedException([
        { path: 'password', message: `At least ${min} characters` },
      ]);
    }
  }

  /**
   * @returns The user inside the transaction.
   * @throws AppException 404 USER_NOT_FOUND (also for SUPER_ADMIN users).
   */
  private async load(tx: TenantTx, id: string): Promise<UserRow> {
    const row = await tx.user.findFirst({ where: { id, ...VISIBLE_WHERE }, include: USER_INCLUDE });
    if (!row) throw userNotFound();
    return row;
  }

  /**
   * {@link load} for a change: the caller must hold every permission of the user's role.
   *
   * @throws AppException 404 USER_NOT_FOUND, 403 CANNOT_GRANT_PERMISSION.
   */
  private async loadManageable(tx: TenantTx, id: string): Promise<UserRow> {
    const row = await this.load(tx, id);
    await assertRoleWithinReach(
      tx,
      requirePrincipal(),
      row.role.id,
      { entity: 'User', entityId: id, entityLabel: userAuditLabel(row) },
      'This user has permissions that you do not have. Ask an administrator to change the account.',
    );
    return row;
  }

  /**
   * A role the caller may give to somebody.
   *
   * @throws AppException 400 ROLE_NOT_ASSIGNABLE, 403 CANNOT_GRANT_PERMISSION.
   */
  private async grantableRole(
    tx: TenantTx,
    roleId: string,
  ): Promise<{ id: string; code: string; name: string }> {
    const role = await assertAssignableRole(tx, roleId);
    await assertRoleWithinReach(
      tx,
      requirePrincipal(),
      role.id,
      { entity: 'Role', entityId: role.id, entityLabel: `Role ${role.code}` },
      'You can only give a role whose permissions you have yourself.',
    );
    return role;
  }

  /**
   * Runs a write transaction, turning a unique-index race into 409 CONFLICT and recording a
   * refused escalation (denied `SECURITY.PERMISSION_DENIED`) after the rollback.
   */
  private async inTransaction(work: (tx: TenantTx) => Promise<void>): Promise<void> {
    try {
      await this.db.client.$transaction(work);
    } catch (err) {
      if (isUniqueViolation(err)) throw concurrentSaveConflict();
      if (err instanceof EscalationDenied) await this.audit.recordOutcome(err.auditEvent());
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

/** Whether a role is the built-in ADMIN role. */
function isAdminRole(role: { code: string }): boolean {
  return role.code === RoleCode.ADMIN;
}

/**
 * A user who neither can be reached to sign in nor receives visitors has no purpose.
 *
 * @throws AppException 400 LOGIN_METHOD_REQUIRED.
 */
function assertReachable(email: string | null, phone: string | null, isHost: boolean): void {
  if (email || phone || isHost) return;
  throw new AppException(
    HttpStatus.BAD_REQUEST,
    AdminPeopleErrorCode.LOGIN_METHOD_REQUIRED,
    'Give an email or a mobile number so the user can sign in, or turn on "Receives visitors".',
  );
}

/** The host fields of a body; the home site defaults to the first allowed site. */
function hostInput(
  body: CreateAdminUser | UpdateAdminUser,
  email: string | null,
  phone: string | null,
  siteIds: readonly string[],
): HostInput {
  return {
    name: body.name,
    email,
    phone,
    ...(body.employeeCode !== undefined ? { employeeCode: body.employeeCode } : {}),
    homeSiteId: body.homeSiteId ?? (siteIds[0] as string),
    department: body.department ?? null,
    managerId: body.managerId ?? null,
  };
}

/**
 * A made-up employee code that is free in the tenant: 8 hex characters of the record id, or 12
 * on the (very unlikely) clash.
 */
async function freeGeneratedCode(tx: TenantTx, employeeId: string): Promise<string> {
  const short = generatedEmployeeCode(employeeId);
  const taken =
    (await tx.employee.count({ where: { code: short } })) +
    (await tx.user.count({ where: { employeeCode: short } }));
  return taken === 0 ? short : generatedEmployeeCode(employeeId, 12);
}

/**
 * The manager must be another host record of the tenant, and must not report (directly or
 * through others) to this one.
 *
 * @throws AppException 400 MANAGER_NOT_FOUND / MANAGER_CYCLE.
 */
async function assertManager(tx: TenantTx, employeeId: string, managerId: string): Promise<void> {
  if (managerId === employeeId) throw managerNotFound();
  const all = await tx.employee.findMany({ select: { id: true, managerId: true } });
  const managerOf = new Map(all.map((e) => [e.id, e.managerId]));
  if (!managerOf.has(managerId)) throw managerNotFound();
  if (wouldCreateManagerCycle(employeeId, managerId, managerOf)) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      AdminPeopleErrorCode.MANAGER_CYCLE,
      'This manager reports to the user, directly or through others. Choose another manager.',
    );
  }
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
