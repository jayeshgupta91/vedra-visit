/**
 * @file permission.guard.ts
 * @module auth
 *
 * Global authorisation guard (APP_GUARD, runs after JwtAuthGuard): enforces
 * `@RequirePermission(...)` (the user must hold ALL listed permissions) and
 * `@RequireAnyPermission(...)` (at least one); the principal's
 * permission set was loaded from `role_permissions` by JwtAuthGuard for this request.
 * A refusal is recorded as `SECURITY.PERMISSION_DENIED` (outcome DENIED) in its own transaction
 * and answered with 403 FORBIDDEN (SYSTEM_DESIGN §10, §11.1).
 */
import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, Outcome, type Permission } from '@entrygate/shared';
import type { Request } from 'express';
import {
  ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../../common/auth/auth.decorators.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { AuditService } from '../audit/audit.service.js';

/**
 * Lists the permissions a principal lacks.
 *
 * @param required - From `@RequirePermission`.
 * @param held     - The principal's permissions.
 * @returns Missing codes (empty = allowed).
 */
export function missingPermissions(
  required: readonly Permission[],
  held: ReadonlySet<string>,
): Permission[] {
  return required.filter((p) => !held.has(p));
}

/** Enforces `@RequirePermission`. */
@Injectable()
export class PermissionGuard implements CanActivate {
  /**
   * @param reflector - Reads the decorator metadata.
   * @param audit     - Records refusals.
   */
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  /**
   * @param context - Nest execution context.
   * @returns true when no permission is required or all are held.
   * @throws AppException 403 FORBIDDEN (audited), 401 when a permission route has no principal.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const anyOf = this.reflector.getAllAndOverride<Permission[] | undefined>(ANY_PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length && !anyOf?.length) return true;

    const principal = RequestContext.current()?.principal;
    // `@Public()` together with `@RequirePermission` is a programming error: refuse, don't open.
    if (!principal) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.UNAUTHENTICATED,
        'Please sign in again.',
      );
    }
    const missing = missingPermissions(required ?? [], principal.permissions);
    const anyOk = !anyOf?.length || anyOf.some((p) => principal.permissions.has(p));
    if (missing.length === 0 && anyOk) return true;

    const req = context.switchToHttp().getRequest<Request>();
    await this.audit.recordOutcome({
      action: 'SECURITY.PERMISSION_DENIED',
      outcome: Outcome.DENIED,
      // Handler name, not the URL: query strings may carry personal data (search terms).
      meta: {
        required: required ?? [],
        anyOf: anyOf ?? [],
        missing,
        method: req.method,
        handler: `${context.getClass().name}.${context.getHandler().name}`,
      },
    });
    throw new AppException(
      HttpStatus.FORBIDDEN,
      ErrorCode.FORBIDDEN,
      'You do not have permission to do this.',
    );
  }
}
