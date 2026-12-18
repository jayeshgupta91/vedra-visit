/**
 * @file users.service.ts
 * @module users
 *
 * Loads users for authentication and builds the `AuthUser` payload of the §3.1 contract
 * (login, refresh and `GET /me`). All queries go through the tenant-scoped client
 * (TenantPrismaService), so they only ever see the RequestContext tenant: this is the reference
 * example of the pattern for later modules.
 *
 * Step 1 only reads users; user administration (with audit diffs) is a step-2+ admin module.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { type AuthUser, ErrorCode, type Permission, isPermission } from '@entrygate/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';

/** Relations loaded with a user for authentication and the AuthUser payload. */
const USER_ACCESS_INCLUDE = {
  role: { include: { permissions: { select: { permission: true } } } },
  tenant: { select: { id: true, name: true, slug: true, status: true } },
  // Whether the user receives visitors (an active host record, ADR-041).
  employee: { select: { isActive: true } },
} as const;

/** A user row with its role, permissions and tenant (what auth needs). */
export interface UserWithAccess {
  id: string;
  tenantId: string;
  name: string;
  employeeCode: string | null;
  employeeId: string | null;
  isActive: boolean;
  siteIds: string[];
  role: { code: string; name: string; permissions: Array<{ permission: string }> };
  tenant: { id: string; name: string; slug: string; status: string };
  /** The linked host record; inactive = "Receives visitors" is off. */
  employee?: { isActive: boolean } | null;
}

/**
 * Effective permissions of a user: the role's grants that exist in the catalogue. Unknown codes
 * (e.g. left over from a removed permission) are ignored rather than trusted.
 *
 * @param user - User with role permissions.
 * @returns Sorted permission codes.
 */
export function effectivePermissions(user: Pick<UserWithAccess, 'role'>): Permission[] {
  return user.role.permissions
    .map((p) => p.permission)
    .filter(isPermission)
    .sort();
}

/**
 * A label for audit rows that identifies the account without personal data (§11.4): the
 * employee code when there is one (an org-assigned code), otherwise the role.
 *
 * @param user - The user.
 * @returns e.g. `User E001` or `User (ADMIN)`.
 */
export function userAuditLabel(user: {
  employeeCode: string | null;
  role: { code: string };
}): string {
  return user.employeeCode ? `User ${user.employeeCode}` : `User (${user.role.code})`;
}

/** Tenant-scoped user reads for auth and `/me`. */
@Injectable()
export class UsersService {
  /** @param db - Tenant-scoped Prisma client. */
  constructor(private readonly db: TenantPrismaService) {}

  /**
   * Loads an active user of the context tenant with role, permissions and tenant.
   *
   * @param userId - User id (from the access token or a verified login).
   * @returns The user, or null when missing, inactive or the tenant is not ACTIVE.
   */
  async findActiveWithAccess(userId: string): Promise<UserWithAccess | null> {
    const user = await this.db.client.user.findFirst({
      where: { id: userId, isActive: true },
      include: USER_ACCESS_INCLUDE,
    });
    if (!user || user.tenant.status !== 'ACTIVE') return null;
    return user;
  }

  /**
   * Builds the `AuthUser` payload (ROADMAP §3.1) for a loaded user.
   *
   * @param user - User with access relations.
   * @returns The contract payload; `sites` lists only active sites of the tenant.
   */
  async toAuthUser(user: UserWithAccess): Promise<AuthUser> {
    const sites = user.siteIds.length
      ? await this.db.client.site.findMany({
          where: { id: { in: user.siteIds }, isActive: true },
          select: { id: true, name: true, code: true },
          orderBy: { name: 'asc' },
        })
      : [];
    const authUser: AuthUser = {
      id: user.id,
      name: user.name,
      role: { code: user.role.code, name: user.role.name },
      permissions: effectivePermissions(user),
      tenant: { id: user.tenant.id, name: user.tenant.name, slug: user.tenant.slug },
      sites,
    };
    // Only for a user who receives visitors: the web app opens the host screens on it, and a
    // switched-off host record must not keep them (ADR-041).
    if (user.employeeId && user.employee?.isActive) authUser.employeeId = user.employeeId;
    return authUser;
  }

  /**
   * `GET /me`: the current user.
   *
   * @param userId - From the RequestContext principal.
   * @returns The AuthUser payload.
   * @throws AppException 401 UNAUTHENTICATED if the user is gone or deactivated.
   */
  async getAuthUser(userId: string): Promise<AuthUser> {
    const user = await this.findActiveWithAccess(userId);
    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.UNAUTHENTICATED,
        'Please sign in again.',
      );
    }
    return this.toAuthUser(user);
  }
}
