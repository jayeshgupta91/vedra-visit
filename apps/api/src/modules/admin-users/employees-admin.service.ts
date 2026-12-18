/**
 * @file employees-admin.service.ts
 * @module admin-users
 *
 * Employee (host) administration for the admin Employees screen (ADR-025,
 * contracts/admin-users.ts, permission `org.manage`). An employee may have a login: a user
 * with the HOST role, `employee_code` = the employee's code, `employee_id` = the employee, the
 * employee's site as its only site, and a PIN. That login is created here (on create with a
 * `pin`, or later with `POST /admin/employees/:id/pin`), never on the staff screen.
 *
 * Login role (ADR-041): HOST by default; `loginRoleId` on create (with a pin) or update picks
 * another, e.g. ADMIN or a custom "Director" role, so one code + PIN is admin AND host (the
 * employee link keeps the host screens). The role passes the staff screen's assignability
 * check plus no-escalation (the actor must hold all its permissions); SUPER_ADMIN never. A
 * change revokes the login's sessions so the new permissions apply at the next sign-in, and an
 * admin cannot change their own login's role.
 *
 * Keeping the two rows in step, in the same transaction as the change:
 *   - the employee's code is immutable (it is the login id);
 *   - a site or name change is copied to the linked user (`site_ids`: the old site is
 *     replaced by the new one, other sites of a non-host user stay);
 *   - deactivating the employee deactivates the user and revokes their sessions, so they drop
 *     out of the host picker (`GET /employees` lists active employees only) and cannot sign in;
 *     reactivating reactivates both.
 *
 * Audit: `ADMIN.EMPLOYEE_*` for the employee, `ADMIN.USER_*` for the linked login, and
 * `AUTH.SESSION_REVOKED`, all in the write's transaction. `changes` hold field names plus
 * non-personal values only (employeeAuditSnapshot); the PIN is never recorded.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AdminPeopleErrorCode,
  RoleCode,
  type CreateEmployee,
  type EmployeeAdmin,
  type EmployeeAdminQuery,
  type UpdateEmployee,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { PasswordHasher } from '../auth/credentials.js';
import { userAuditLabel } from '../users/users.service.js';
import {
  assertAssignableRole,
  assertEmployeeCodeFree,
  assertSitesExist,
  cannotModifySelf,
  concurrentSaveConflict,
  hostRole,
  isUniqueViolation,
} from './people-checks.js';
import {
  EMPLOYEE_REDACTED_FIELDS,
  STAFF_REDACTED_FIELDS,
  employeeAuditSnapshot,
  linkedUserSiteIds,
  staffAuditSnapshot,
  wouldCreateManagerCycle,
} from './people-rules.js';
import { keepOwn } from './staff-users.service.js';

/** Relations loaded with an employee. */
const EMPLOYEE_INCLUDE = {
  site: { select: { id: true, code: true, name: true } },
  manager: { select: { id: true, code: true, name: true } },
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      employeeCode: true,
      passwordHash: true,
      pinHash: true,
      siteIds: true,
      isActive: true,
      role: { select: { id: true, code: true, name: true } },
    },
  },
} as const;

/** An employee row with site, manager and linked login. */
export type EmployeeRow = Prisma.EmployeeGetPayload<{ include: typeof EMPLOYEE_INCLUDE }>;

/** The linked login of an employee row. */
type LinkedUser = NonNullable<EmployeeRow['user']>;

/** Safety cap of the unpaginated admin list (the contract has no cursor yet). */
const LIST_LIMIT = 500;

/**
 * Maps an employee row to the `EmployeeAdmin` contract (full phone: admins only).
 *
 * @param row - Employee with relations.
 * @returns The contract shape; `canLogin` = an active linked user with a PIN.
 */
export function toEmployeeAdmin(row: EmployeeRow): EmployeeAdmin {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    email: row.email,
    department: row.department,
    site: row.site,
    manager: row.manager,
    isActive: row.isActive,
    canLogin: Boolean(row.user?.isActive && row.user.pinHash && row.user.employeeCode),
    login: row.user ? { userId: row.user.id, role: row.user.role } : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function employeeNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    AdminPeopleErrorCode.EMPLOYEE_NOT_FOUND,
    'This employee no longer exists.',
  );
}

function managerNotFound(): AppException {
  return new AppException(
    HttpStatus.BAD_REQUEST,
    AdminPeopleErrorCode.MANAGER_NOT_FOUND,
    'Choose another manager: this one does not exist or is the employee themself.',
  );
}

/** The audit snapshot of a linked user (its role code is part of the row). */
function linkedUserSnapshot(u: LinkedUser): Record<string, unknown> {
  return staffAuditSnapshot({ ...u, roleCode: u.role.code });
}

/** Employee administration. */
@Injectable()
export class EmployeesAdminService {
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
  ) {}

  /**
   * `GET /admin/employees`.
   *
   * @param query - `search` (name, code, department, email, phone), `siteId`, `active`.
   * @returns Employees by name (at most 500).
   */
  async list(query: EmployeeAdminQuery): Promise<EmployeeAdmin[]> {
    const q = query.search?.trim();
    const rows = await this.db.client.employee.findMany({
      where: {
        ...(query.siteId ? { siteId: query.siteId } : {}),
        ...(query.active ? { isActive: query.active === 'true' } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { code: { contains: q, mode: 'insensitive' } },
                { department: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q } },
              ],
            }
          : {}),
      },
      include: EMPLOYEE_INCLUDE,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: LIST_LIMIT,
    });
    return rows.map(toEmployeeAdmin);
  }

  /**
   * @param id - Employee id.
   * @returns The employee.
   * @throws AppException 404 EMPLOYEE_NOT_FOUND.
   */
  async get(id: string): Promise<EmployeeAdmin> {
    const row = await this.db.client.employee.findFirst({
      where: { id },
      include: EMPLOYEE_INCLUDE,
    });
    if (!row) throw employeeNotFound();
    return toEmployeeAdmin(row);
  }

  /**
   * `POST /admin/employees`. With `pin`, the login is created in the same transaction, with
   * `loginRoleId` as its role (HOST when absent).
   *
   * @param body - Validated body (code upper-cased).
   * @returns The new employee.
   * @throws 400 SITE_NOT_FOUND / MANAGER_NOT_FOUND / ROLE_NOT_ASSIGNABLE,
   *         403 ROLE_NOT_ASSIGNABLE (escalation), 409 EMPLOYEE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.EMPLOYEE_CREATED` (+ `ADMIN.USER_CREATED` with a PIN).
   */
  async create(body: CreateEmployee): Promise<EmployeeAdmin> {
    const pinHash = body.pin ? await this.hasher.hash(body.pin) : null;
    const tenantId = RequestContext.requireTenantId();
    const id = uuidv7();
    await this.inTransaction(async (tx) => {
      await assertSitesExist(tx, [body.siteId]);
      if (body.managerId) await this.assertManager(tx, id, body.managerId);
      await assertEmployeeCodeFree(tx, body.code);
      const data = {
        code: body.code,
        name: body.name,
        phone: body.phone ?? null,
        email: body.email ?? null,
        department: body.department ?? null,
        siteId: body.siteId,
        managerId: body.managerId ?? null,
        isActive: true,
      };
      await tx.employee.create({ data: { id, tenantId, ...data } });
      await this.audit.record(tx, {
        action: 'ADMIN.EMPLOYEE_CREATED',
        entity: 'Employee',
        entityId: id,
        entityLabel: `Employee ${data.code}`,
        changes: diff(null, employeeAuditSnapshot(data), { redact: EMPLOYEE_REDACTED_FIELDS }),
        meta: { loginCreated: pinHash !== null },
      });
      if (pinHash) await this.createHostLogin(tx, { id, ...data }, pinHash, body.loginRoleId);
    });
    return this.get(id);
  }

  /**
   * `PUT /admin/employees/:id`. The code cannot change (it is not in the body).
   *
   * @param id   - Employee id.
   * @param body - Validated body.
   * @returns The updated employee.
   * @throws 404 EMPLOYEE_NOT_FOUND, 400 SITE_NOT_FOUND / MANAGER_NOT_FOUND / MANAGER_CYCLE /
   *         ROLE_NOT_ASSIGNABLE, 403 ROLE_NOT_ASSIGNABLE (escalation), 409 EMPLOYEE_NO_LOGIN /
   *         CANNOT_MODIFY_SELF (login role).
   * @sideeffect Audit `ADMIN.EMPLOYEE_UPDATED` (+ `ADMIN.USER_UPDATED` when the linked login's
   *             name, sites or role change; a role change also revokes its sessions). Nothing is
   *             written when nothing changed.
   */
  async update(id: string, body: UpdateEmployee): Promise<EmployeeAdmin> {
    await this.inTransaction(async (tx) => {
      const current = await this.load(tx, id);
      // The role first, so a refused role fails before the profile is written (the transaction
      // would roll back either way). syncLinkedUser below diffs name/sites only.
      if (body.loginRoleId !== undefined) await this.changeLoginRole(tx, current, body.loginRoleId);
      await assertSitesExist(tx, [body.siteId]);
      const managerId = body.managerId ?? null;
      if (managerId && managerId !== current.managerId) {
        await this.assertManager(tx, id, managerId);
      }
      const next = {
        name: body.name,
        phone: body.phone ?? null,
        email: body.email ?? null,
        department: body.department ?? null,
        siteId: body.siteId,
        managerId,
      };
      const changes = diff(
        employeeAuditSnapshot(current),
        employeeAuditSnapshot({ ...current, ...next }),
        { redact: EMPLOYEE_REDACTED_FIELDS },
      );
      if (changes.length === 0) return;
      await tx.employee.update({ where: { id }, data: next });
      await this.audit.record(tx, {
        action: 'ADMIN.EMPLOYEE_UPDATED',
        entity: 'Employee',
        entityId: id,
        entityLabel: `Employee ${current.code}`,
        changes,
      });
      if (current.user) await this.syncLinkedUser(tx, current, current.user, next);
    });
    return this.get(id);
  }

  /**
   * `POST /admin/employees/:id/pin`: creates the HOST login when the employee has none,
   * otherwise sets the new PIN, clears a lockout, re-enables the login and ends its sessions.
   *
   * @param id  - Employee id.
   * @param pin - New PIN.
   * @throws 404 EMPLOYEE_NOT_FOUND, 409 EMPLOYEE_INACTIVE / EMPLOYEE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.USER_CREATED` or `ADMIN.USER_PIN_RESET` (+ `AUTH.SESSION_REVOKED`).
   */
  async setPin(id: string, pin: string): Promise<void> {
    const pinHash = await this.hasher.hash(pin);
    await this.inTransaction(async (tx) => {
      const employee = await this.load(tx, id);
      if (!employee.isActive) {
        throw new AppException(
          HttpStatus.CONFLICT,
          AdminPeopleErrorCode.EMPLOYEE_INACTIVE,
          'Reactivate this employee before giving them a login.',
        );
      }
      const user = employee.user;
      if (!user) {
        // The code may be held by an unlinked account (e.g. a staff login with that code).
        await assertEmployeeCodeFree(tx, employee.code, { employeeId: id });
        await this.createHostLogin(tx, employee, pinHash);
        return;
      }
      const codeChanged = user.employeeCode !== employee.code;
      if (codeChanged) {
        await assertEmployeeCodeFree(tx, employee.code, { userId: user.id, employeeId: id });
      }
      const after = { ...user, employeeCode: employee.code, pinHash, isActive: true };
      await tx.user.update({
        where: { id: user.id },
        data: {
          employeeCode: employee.code,
          pinHash,
          isActive: true,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      const sessionsRevoked = await this.auth.revokeUserSessions(
        tx,
        user.id,
        'PIN_RESET',
        keepOwn(user.id),
      );
      await this.audit.record(tx, {
        action: 'ADMIN.USER_PIN_RESET',
        entity: 'User',
        entityId: user.id,
        entityLabel: userAuditLabel({ employeeCode: employee.code, role: user.role }),
        changes: [
          // "was reset" only: both sides masked by the secret field name.
          ...diff({ pin: user.pinHash ? 'previous' : null }, { pin: 'new' }),
          ...diff(linkedUserSnapshot(user), linkedUserSnapshot(after), {
            redact: STAFF_REDACTED_FIELDS,
          }),
        ],
        meta: { employeeId: id, sessionsRevoked },
      });
    });
  }

  /**
   * `POST /admin/employees/:id/status`: (de)activates the employee and its login together.
   *
   * @param id       - Employee id.
   * @param isActive - Target state.
   * @returns The employee.
   * @throws 404 EMPLOYEE_NOT_FOUND, 409 CANNOT_MODIFY_SELF (the admin's own login).
   * @sideeffect Audit `ADMIN.EMPLOYEE_DEACTIVATED/REACTIVATED` and, for the login,
   *             `ADMIN.USER_DEACTIVATED/REACTIVATED` (+ `AUTH.SESSION_REVOKED`).
   */
  async setActive(id: string, isActive: boolean): Promise<EmployeeAdmin> {
    const principal = requirePrincipal();
    await this.db.client.$transaction(async (tx) => {
      const employee = await this.load(tx, id);
      const user = employee.user;
      if (!isActive && user?.id === principal.userId) throw cannotModifySelf('deactivate');
      if (employee.isActive !== isActive) {
        await tx.employee.update({ where: { id }, data: { isActive } });
        await this.audit.record(tx, {
          action: isActive ? 'ADMIN.EMPLOYEE_REACTIVATED' : 'ADMIN.EMPLOYEE_DEACTIVATED',
          entity: 'Employee',
          entityId: id,
          entityLabel: `Employee ${employee.code}`,
          changes: diff({ isActive: employee.isActive }, { isActive }),
        });
      }
      if (user && user.isActive !== isActive) {
        await tx.user.update({ where: { id: user.id }, data: { isActive } });
        if (!isActive) await this.auth.revokeUserSessions(tx, user.id, 'EMPLOYEE_DEACTIVATED');
        await this.audit.record(tx, {
          action: isActive ? 'ADMIN.USER_REACTIVATED' : 'ADMIN.USER_DEACTIVATED',
          entity: 'User',
          entityId: user.id,
          entityLabel: userAuditLabel(user),
          changes: diff({ isActive: user.isActive }, { isActive }),
          meta: { employeeId: id },
        });
      }
    });
    return this.get(id);
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /**
   * The role an employee's login may get: HOST, or a staff role whose permissions the actor
   * holds (never SUPER_ADMIN).
   *
   * @throws AppException 400 / 403 ROLE_NOT_ASSIGNABLE.
   */
  private loginRole(tx: TenantTx, roleId: string): Promise<{ id: string; code: string; name: string }> {
    return assertAssignableRole(tx, roleId, {
      allowHost: true,
      held: requirePrincipal().permissions,
    });
  }

  /**
   * Changes the role of the employee's login, revokes its sessions and records
   * `ADMIN.USER_UPDATED` (role code only). No-op when the role is unchanged.
   *
   * @throws 409 EMPLOYEE_NO_LOGIN (no login yet: set a PIN first), 409 CANNOT_MODIFY_SELF,
   *         400 / 403 ROLE_NOT_ASSIGNABLE (also for a SUPER_ADMIN login).
   */
  private async changeLoginRole(tx: TenantTx, employee: EmployeeRow, roleId: string): Promise<void> {
    const user = employee.user;
    if (!user) {
      // Simpler than creating a login here: the PIN is set on its own endpoint, and the drawer
      // shows the role picker of an existing employee only once they have a login.
      throw new AppException(
        HttpStatus.CONFLICT,
        AdminPeopleErrorCode.EMPLOYEE_NO_LOGIN,
        'This employee has no login yet. Set a PIN first, then choose the login role.',
      );
    }
    if (user.role.id === roleId) return;
    if (user.id === requirePrincipal().userId) throw cannotModifySelf('change the role of');
    // A SUPER_ADMIN login linked to an employee belongs to the Vedra Tech operator.
    if (user.role.code === RoleCode.SUPER_ADMIN) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        AdminPeopleErrorCode.ROLE_NOT_ASSIGNABLE,
        'The role of this login cannot be changed here.',
      );
    }
    const role = await this.loginRole(tx, roleId);
    await tx.user.update({ where: { id: user.id }, data: { roleId: role.id } });
    // The permission guard re-reads permissions per request, but the web app's /me copy (which
    // screens it shows) is from sign-in: ending the sessions makes both agree at the next one.
    const sessionsRevoked = await this.auth.revokeUserSessions(tx, user.id, 'ROLE_CHANGED');
    await this.audit.record(tx, {
      action: 'ADMIN.USER_UPDATED',
      entity: 'User',
      entityId: user.id,
      entityLabel: userAuditLabel({ employeeCode: user.employeeCode, role }),
      changes: diff(linkedUserSnapshot(user), linkedUserSnapshot({ ...user, role }), {
        redact: STAFF_REDACTED_FIELDS,
      }),
      meta: { employeeId: employee.id, roleId: role.id, sessionsRevoked },
    });
  }

  /** Creates the login of an employee (HOST unless `roleId`) and records `ADMIN.USER_CREATED`. */
  private async createHostLogin(
    tx: TenantTx,
    employee: { id: string; code: string; name: string; siteId: string },
    pinHash: string,
    roleId?: string,
  ): Promise<void> {
    const role = roleId ? await this.loginRole(tx, roleId) : await hostRole(tx);
    const userId = uuidv7();
    const data = {
      name: employee.name,
      // The login is by code + PIN; the employee's email/phone stay on the employee row, so a
      // host never collides with a staff account's login email.
      email: null,
      phone: null,
      employeeCode: employee.code,
      passwordHash: null,
      pinHash,
      siteIds: [employee.siteId],
      isActive: true,
    };
    await tx.user.create({
      data: {
        id: userId,
        tenantId: RequestContext.requireTenantId(),
        roleId: role.id,
        employeeId: employee.id,
        ...data,
      },
    });
    await this.audit.record(tx, {
      action: 'ADMIN.USER_CREATED',
      entity: 'User',
      entityId: userId,
      entityLabel: userAuditLabel({ employeeCode: employee.code, role }),
      changes: diff(null, staffAuditSnapshot({ ...data, roleCode: role.code }), {
        redact: STAFF_REDACTED_FIELDS,
      }),
      meta: { employeeId: employee.id },
    });
  }

  /** Copies a name or site change of the employee to its login and audits it. */
  private async syncLinkedUser(
    tx: TenantTx,
    employee: EmployeeRow,
    user: LinkedUser,
    next: { name: string; siteId: string },
  ): Promise<void> {
    const siteIds = linkedUserSiteIds(user.role.code, user.siteIds, employee.siteId, next.siteId);
    const after = { ...user, name: next.name, siteIds };
    const changes = diff(linkedUserSnapshot(user), linkedUserSnapshot(after), {
      redact: STAFF_REDACTED_FIELDS,
    });
    if (changes.length === 0) return;
    await tx.user.update({ where: { id: user.id }, data: { name: next.name, siteIds } });
    await this.audit.record(tx, {
      action: 'ADMIN.USER_UPDATED',
      entity: 'User',
      entityId: user.id,
      entityLabel: userAuditLabel(user),
      changes,
      meta: { employeeId: employee.id },
    });
  }

  /**
   * The manager must be another employee of the tenant, and must not report (directly or
   * through others) to this employee.
   *
   * @throws AppException 400 MANAGER_NOT_FOUND / MANAGER_CYCLE.
   */
  private async assertManager(tx: TenantTx, employeeId: string, managerId: string): Promise<void> {
    if (managerId === employeeId) throw managerNotFound();
    const all = await tx.employee.findMany({ select: { id: true, managerId: true } });
    const managerOf = new Map(all.map((e) => [e.id, e.managerId]));
    if (!managerOf.has(managerId)) throw managerNotFound();
    if (wouldCreateManagerCycle(employeeId, managerId, managerOf)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        AdminPeopleErrorCode.MANAGER_CYCLE,
        'This manager reports to the employee, directly or through others. Choose another manager.',
      );
    }
  }

  /**
   * @returns The employee with relations, inside the transaction.
   * @throws AppException 404 EMPLOYEE_NOT_FOUND.
   */
  private async load(tx: TenantTx, id: string): Promise<EmployeeRow> {
    const row = await tx.employee.findFirst({ where: { id }, include: EMPLOYEE_INCLUDE });
    if (!row) throw employeeNotFound();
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
}
