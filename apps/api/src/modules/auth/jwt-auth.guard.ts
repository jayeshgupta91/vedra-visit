/**
 * @file jwt-auth.guard.ts
 * @module auth
 *
 * Global authentication guard (APP_GUARD): every route needs a valid `Authorization: Bearer`
 * access token unless it is marked `@Public()`.
 *
 * Per request it:
 *   1. verifies the JWT (HS256, issuer, audience, expiry) and its claim shapes;
 *   2. puts the token's tenant into the RequestContext, then loads the user, role permissions
 *      and session through the tenant-scoped client. Permissions are read from the database on
 *      every request (not trusted from the token), so a role change or deactivation applies
 *      immediately; the session check makes logout and reuse-revocation kill live access
 *      tokens too (ADR-017);
 *   3. sets the principal + USER actor in the RequestContext;
 *   4. validates the `x-gate-id` header against the user's tenant and sites
 *      (403 GATE_NOT_ALLOWED, audited) and records gate + site in the context (only for an
 *      active gate at an active site; check-in through an inactive one is 409 GATE_INACTIVE).
 */
import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode, Outcome } from '@entrygate/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { IS_PUBLIC_KEY } from '../../common/auth/auth.decorators.js';
import { type Principal, RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { UsersService, effectivePermissions } from '../users/users.service.js';

/** Expected access-token claims (anything else is rejected). */
const ClaimsSchema = z.object({
  sub: z.uuid(),
  tid: z.uuid(),
  sid: z.uuid(),
  rol: z.string(),
});

function unauthenticated(): AppException {
  return new AppException(
    HttpStatus.UNAUTHORIZED,
    ErrorCode.UNAUTHENTICATED,
    'Please sign in again.',
  );
}

/**
 * Extracts the bearer token.
 *
 * @param req - Express request.
 * @returns The token or null.
 */
function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

/** Authenticates every non-public route. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  /**
   * @param reflector - Reads `@Public()`.
   * @param jwt       - Verifies access tokens (options from AuthModule).
   * @param users     - Loads the user with permissions.
   * @param db        - Tenant-scoped client (session and gate checks).
   * @param audit     - Records refused gates.
   */
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * @param context - Nest execution context (HTTP only).
   * @returns true when authenticated (or public).
   * @throws AppException 401 UNAUTHENTICATED, 403 GATE_NOT_ALLOWED.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const token = bearerToken(context.switchToHttp().getRequest<Request>());
    if (!token) throw unauthenticated();
    let raw: unknown;
    try {
      raw = await this.jwt.verifyAsync<Record<string, unknown>>(token);
    } catch {
      throw unauthenticated();
    }
    const parsed = ClaimsSchema.safeParse(raw);
    if (!parsed.success) throw unauthenticated();
    const claims = parsed.data;

    RequestContext.setTenant(claims.tid.toLowerCase());
    const [user, session] = await Promise.all([
      this.users.findActiveWithAccess(claims.sub),
      this.db.client.refreshToken.findFirst({
        where: { familyId: claims.sid, userId: claims.sub, revokedAt: null },
        select: { id: true },
      }),
    ]);
    if (!user || !session) throw unauthenticated();

    const principal: Principal = {
      userId: user.id,
      tenantId: user.tenantId,
      name: user.name,
      roleCode: user.role.code,
      permissions: new Set(effectivePermissions(user)),
      siteIds: user.siteIds,
      sessionId: claims.sid,
    };
    RequestContext.setPrincipal(principal);
    await this.resolveGate(principal);
    return true;
  }

  /**
   * Validates `x-gate-id` (already format-checked by the middleware).
   *
   * A gate of the user's sites that was deactivated (or whose site was) is NOT refused here: the
   * device must still be able to load `GET /gates` to choose a new gate, and check visitors out.
   * No location is recorded for it, and check-in refuses it with 409 GATE_INACTIVE
   * (VisitsService.resolveSite, ADR-027).
   */
  private async resolveGate(principal: Principal): Promise<void> {
    const gateId = RequestContext.get().requestedGateId;
    if (!gateId) return;
    const gate = await this.db.client.gate.findFirst({
      where: { id: gateId },
      select: { id: true, siteId: true, isActive: true, site: { select: { isActive: true } } },
    });
    if (gate && principal.siteIds.includes(gate.siteId)) {
      if (gate.isActive && gate.site.isActive) {
        RequestContext.setLocation({ gateId: gate.id, siteId: gate.siteId });
      }
      return;
    }
    await this.audit.recordOutcome({
      action: 'SECURITY.PERMISSION_DENIED',
      outcome: Outcome.DENIED,
      entity: 'Gate',
      entityId: gateId,
      meta: { reason: 'GATE_NOT_ALLOWED' },
    });
    throw new AppException(
      HttpStatus.FORBIDDEN,
      ErrorCode.GATE_NOT_ALLOWED,
      'This device is set to a gate you cannot use. Choose your gate again.',
    );
  }
}
