/**
 * @file roles-admin.service.ts
 * @module org-admin
 *
 * Roles & permissions editor (ADR-027, contracts/org-admin.ts, permission `user.manage`).
 *
 * Rules:
 *   - ADMIN / SUPER_ADMIN permissions cannot be edited (409 ROLE_LOCKED): an admin removing
 *     `user.manage` from ADMIN could lock the whole tenant out. Their name and description may
 *     change;
 *   - system roles keep their code and cannot be deleted (409 ROLE_IS_SYSTEM); a custom role is
 *     deleted only when no user (active or not) has it (409 ROLE_IN_USE);
 *   - NO ESCALATION: a permission can be added to a role only by someone who holds it
 *     (403 CANNOT_GRANT_PERMISSION, also recorded as a denied `SECURITY.PERMISSION_DENIED`).
 *     Removing permissions is always allowed;
 *   - codes are unique per tenant, and the system role codes are reserved (409 ROLE_CODE_TAKEN);
 *   - unknown permission codes → 400 UNKNOWN_PERMISSION.
 *
 * When a change applies: the permission guard re-reads `role_permissions` from the database on
 * EVERY request (JwtAuthGuard → UsersService.findActiveWithAccess; the access token only carries
 * the user id, tenant, session and role code). So the server enforces a change on the user's
 * very next API call. The web app's copy (`/me` permissions, used to show or hide screens) is
 * refreshed on the next token refresh (≤ 15 min) or login.
 *
 * Audit: `ADMIN.ROLE_CREATED/UPDATED/DELETED` in the same transaction; `changes.permissions`
 * holds the codes added / removed (`{ field: 'permissions', from: removed, to: added }`).
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateRole,
  ErrorCode,
  OrgAdminErrorCode,
  Outcome,
  type PermissionInfo,
  type RoleAdmin,
  type UpdateRole,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import type { AuditChange } from '../audit/audit-diff.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { isUniqueViolation } from '../admin-users/people-checks.js';
import {
  type RolePermissionPlan,
  isLockedRoleCode,
  isReservedRoleCode,
  permissionCatalogue,
  planRolePermissions,
} from './org-admin-rules.js';

/** Relations loaded with a role. */
const ROLE_INCLUDE = {
  permissions: { select: { permission: true } },
  _count: { select: { users: true } },
} as const;

type RoleRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: { permission: string }[];
  _count: { users: number };
};

/** Maps a role row to the contract. */
function toRoleAdmin(r: RoleRow): RoleAdmin {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    isSystem: r.isSystem,
    isLocked: isLockedRoleCode(r.code),
    permissions: r.permissions.map((p) => p.permission).sort(),
    userCount: r._count.users,
  };
}

function roleNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    OrgAdminErrorCode.ROLE_NOT_FOUND,
    'This role no longer exists. Reload the page.',
  );
}

function roleCodeTaken(code: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    OrgAdminErrorCode.ROLE_CODE_TAKEN,
    `The role code ${code} is already in use.`,
  );
}

/**
 * The audit change of a permission edit: removed codes on the `from` side, added on `to`.
 * Permission codes are configuration, not personal data.
 */
function permissionChange(plan: RolePermissionPlan): AuditChange[] {
  if (plan.added.length === 0 && plan.removed.length === 0) return [];
  return [{ field: 'permissions', from: plan.removed, to: plan.added }];
}

/** Roles administration. */
@Injectable()
export class RolesAdminService {
  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** @returns Every role of the tenant (system ones first, then by name). */
  async list(): Promise<RoleAdmin[]> {
    const rows = await this.db.client.role.findMany({
      include: ROLE_INCLUDE,
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toRoleAdmin);
  }

  /** @returns The permission catalogue for the matrix. */
  permissions(): PermissionInfo[] {
    return permissionCatalogue();
  }

  /**
   * `POST /admin/roles`: a custom role.
   *
   * @param body - Validated body (code upper snake case).
   * @returns The role.
   * @throws 400 UNKNOWN_PERMISSION, 403 CANNOT_GRANT_PERMISSION, 409 ROLE_CODE_TAKEN.
   * @sideeffect Audit `ADMIN.ROLE_CREATED`.
   */
  async create(body: CreateRole): Promise<RoleAdmin> {
    if (isReservedRoleCode(body.code)) throw roleCodeTaken(body.code);
    const plan = await this.checkedPlan([], body.permissions, body.code);
    const id = uuidv7();
    const tenantId = RequestContext.requireTenantId();
    await this.write(async (tx) => {
      const taken = await tx.role.findFirst({ where: { code: body.code }, select: { id: true } });
      if (taken) throw roleCodeTaken(body.code);
      await tx.role.create({
        data: {
          id,
          tenantId,
          code: body.code,
          name: body.name,
          description: body.description ?? null,
          isSystem: false,
        },
      });
      if (plan.next.length > 0) {
        await tx.rolePermission.createMany({
          data: plan.next.map((permission) => ({ tenantId, roleId: id, permission })),
        });
      }
      await this.audit.record(tx, {
        action: 'ADMIN.ROLE_CREATED',
        entity: 'Role',
        entityId: id,
        entityLabel: `Role ${body.code}`,
        changes: [
          ...diff(null, {
            code: body.code,
            name: body.name,
            description: body.description ?? null,
          }),
          ...permissionChange(plan),
        ],
      });
    }, roleCodeTaken(body.code));
    return this.get(id);
  }

  /**
   * `PUT /admin/roles/:id`: name, description, permissions (the code is fixed).
   *
   * @param id   - Role id.
   * @param body - Validated body.
   * @returns The role.
   * @throws 404 ROLE_NOT_FOUND, 409 ROLE_LOCKED, 400 UNKNOWN_PERMISSION,
   *         403 CANNOT_GRANT_PERMISSION.
   * @sideeffect Audit `ADMIN.ROLE_UPDATED` (nothing is written when nothing changed).
   */
  async update(id: string, body: UpdateRole): Promise<RoleAdmin> {
    await this.write(async (tx) => {
      const role = await this.load(tx, id);
      const current = role.permissions.map((p) => p.permission);
      // The lock is checked first: for ADMIN it is the real reason, whoever asks.
      const draft = planRolePermissions(current, body.permissions, requirePrincipal().permissions);
      const permissionsChanged = draft.added.length > 0 || draft.removed.length > 0;
      if (permissionsChanged && isLockedRoleCode(role.code)) {
        throw new AppException(
          HttpStatus.CONFLICT,
          OrgAdminErrorCode.ROLE_LOCKED,
          `The permissions of ${role.name} cannot be changed: it must always be able to manage everything.`,
        );
      }
      const plan = await this.checkedPlan(current, body.permissions, role.code);
      const next = { name: body.name, description: body.description ?? null };
      const changes = [
        ...diff({ name: role.name, description: role.description }, next),
        ...permissionChange(plan),
      ];
      if (changes.length === 0) return;
      await tx.role.update({ where: { id }, data: next });
      if (plan.removed.length > 0) {
        await tx.rolePermission.deleteMany({
          where: { roleId: id, permission: { in: plan.removed } },
        });
      }
      if (plan.added.length > 0) {
        await tx.rolePermission.createMany({
          data: plan.added.map((permission) => ({
            tenantId: RequestContext.requireTenantId(),
            roleId: id,
            permission,
          })),
        });
      }
      await this.audit.record(tx, {
        action: 'ADMIN.ROLE_UPDATED',
        entity: 'Role',
        entityId: id,
        entityLabel: `Role ${role.code}`,
        changes,
        meta: { userCount: role._count.users },
      });
    });
    return this.get(id);
  }

  /**
   * `DELETE /admin/roles/:id`: custom roles nobody has.
   *
   * @param id - Role id.
   * @throws 404 ROLE_NOT_FOUND, 409 ROLE_IS_SYSTEM / ROLE_IN_USE.
   * @sideeffect Deletes the role and its permissions; audit `ADMIN.ROLE_DELETED`.
   */
  async remove(id: string): Promise<void> {
    await this.write(async (tx) => {
      const role = await this.load(tx, id);
      if (role.isSystem) {
        throw new AppException(
          HttpStatus.CONFLICT,
          OrgAdminErrorCode.ROLE_IS_SYSTEM,
          'Built-in roles cannot be deleted.',
        );
      }
      if (role._count.users > 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          OrgAdminErrorCode.ROLE_IN_USE,
          `${role._count.users} user(s) have this role. Give them another role first.`,
          { userCount: role._count.users },
        );
      }
      // role_permissions rows go with the role (ON DELETE CASCADE).
      await tx.role.delete({ where: { id } });
      await this.audit.record(tx, {
        action: 'ADMIN.ROLE_DELETED',
        entity: 'Role',
        entityId: id,
        entityLabel: `Role ${role.code}`,
        changes: [
          ...diff({ code: role.code, name: role.name }, null),
          {
            field: 'permissions',
            from: role.permissions.map((p) => p.permission).sort(),
            to: [],
          },
        ],
      });
    });
  }

  // ─── internals ───────────────────────────────────────────────────────────────────────────

  /**
   * Plans a permission change and enforces the catalogue and no-escalation rules. A refused
   * escalation is recorded as a denied `SECURITY.PERMISSION_DENIED` (outside the transaction,
   * which is rolled back), like the permission guard's own 403s.
   *
   * @throws 400 UNKNOWN_PERMISSION, 403 CANNOT_GRANT_PERMISSION.
   */
  private async checkedPlan(
    current: readonly string[],
    requested: readonly string[],
    roleCode: string,
  ): Promise<RolePermissionPlan> {
    const plan = planRolePermissions(current, requested, requirePrincipal().permissions);
    if (plan.unknown.length > 0) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        OrgAdminErrorCode.UNKNOWN_PERMISSION,
        'Some permissions are not known. Reload the page and try again.',
        { unknown: plan.unknown },
      );
    }
    if (plan.notHeld.length > 0) {
      await this.audit.recordOutcome({
        action: 'SECURITY.PERMISSION_DENIED',
        outcome: Outcome.DENIED,
        entity: 'Role',
        entityLabel: `Role ${roleCode}`,
        meta: { reason: OrgAdminErrorCode.CANNOT_GRANT_PERMISSION, permissions: plan.notHeld },
      });
      throw new AppException(
        HttpStatus.FORBIDDEN,
        OrgAdminErrorCode.CANNOT_GRANT_PERMISSION,
        'You can only give permissions that you have yourself.',
        { permissions: plan.notHeld },
      );
    }
    return plan;
  }

  /** @returns One role. */
  private async get(id: string): Promise<RoleAdmin> {
    const row = await this.db.client.role.findFirst({ where: { id }, include: ROLE_INCLUDE });
    if (!row) throw roleNotFound();
    return toRoleAdmin(row);
  }

  /** @returns The role inside the transaction. @throws 404 ROLE_NOT_FOUND. */
  private async load(tx: TenantTx, id: string): Promise<RoleRow> {
    const row = await tx.role.findFirst({ where: { id }, include: ROLE_INCLUDE });
    if (!row) throw roleNotFound();
    return row;
  }

  /** Runs a write transaction; a unique-index race becomes the given 409 (or CONFLICT). */
  private async write(work: (tx: TenantTx) => Promise<void>, onDuplicate?: AppException) {
    try {
      await this.db.client.$transaction(work);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw (
          onDuplicate ??
          new AppException(
            HttpStatus.CONFLICT,
            ErrorCode.CONFLICT,
            'This role was changed by someone else a moment ago. Reload and try again.',
          )
        );
      }
      throw err;
    }
  }
}
