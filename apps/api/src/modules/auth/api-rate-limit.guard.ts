/**
 * @file api-rate-limit.guard.ts
 * @module auth
 *
 * General API rate limit (SECURITY_PLAN A1, ADR-045). Before this, only the auth routes and the
 * integrity check were limited, so a stolen token or a script could hammer any endpoint and use
 * up the small DB pool and the 2 vCPUs. Two fixed-window buckets per minute:
 *   - per client IP, on every route (public ones too): {@link ApiIpRateLimitGuard}, registered
 *     as the FIRST global guard, so a flood is refused before any token check or DB query;
 *   - per signed-in user: {@link ApiUserRateLimitGuard}, registered right after JwtAuthGuard
 *     (the user is known) and before PermissionGuard (so 403 floods are limited too).
 * Limits come from env (`RATE_LIMIT_IP_PER_MIN`, `RATE_LIMIT_USER_PER_MIN`): they protect this
 * server, so they are infrastructure values, not tenant settings. `@SkipApiRateLimit()` exempts
 * `GET /health`.
 *
 * A refusal is `429 RATE_LIMITED` in the standard error shape with `details.retryAfterSeconds`
 * and a `Retry-After` header. It is audited as `SECURITY.RATE_LIMITED` (meta: handler, scope,
 * limit, window; no personal data) at most once per key per window, in the tenant of the
 * request: the user's tenant, or for the IP bucket the tenant of a VALID bearer token if one was
 * sent. Without a tenant it is only logged (ADR-016). State is in memory and bounded
 * (FixedWindowLimiter, BoundedDedupe): one API process (PM2 fork mode, SYSTEM_DESIGN §12).
 */
import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode, Outcome } from '@entrygate/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SKIP_API_RATE_LIMIT_KEY } from '../../common/auth/auth.decorators.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { BoundedDedupe } from '../../common/rate-limit/bounded-dedupe.js';
import {
  FixedWindowLimiter,
  type FixedWindowDecision,
} from '../../common/rate-limit/fixed-window-limiter.js';
import { AuditService } from '../audit/audit.service.js';

/** Window of both buckets. */
const WINDOW_MS = 60_000;

/** Limits of the general API rate limit (requests per minute). */
export interface ApiRateLimitOptions {
  ipPerMinute: number;
  userPerMinute: number;
}

/** Injection token of {@link ApiRateLimitOptions} (tests override it). */
export const API_RATE_LIMIT_OPTIONS = Symbol('API_RATE_LIMIT_OPTIONS');

/**
 * Provider of {@link API_RATE_LIMIT_OPTIONS} from the validated environment.
 */
export const apiRateLimitOptionsProvider = {
  provide: API_RATE_LIMIT_OPTIONS,
  inject: [APP_ENV],
  useFactory: (env: AppEnv): ApiRateLimitOptions => ({
    ipPerMinute: env.RATE_LIMIT_IP_PER_MIN,
    userPerMinute: env.RATE_LIMIT_USER_PER_MIN,
  }),
};

/** Which bucket refused a request (audit `meta.scope`). */
type Scope = 'IP' | 'USER';

/** Only the tenant claim is needed to attribute an IP refusal. */
const TenantClaim = z.object({ tid: z.uuid() });

/**
 * Holds both buckets and the audit dedupe; shared by the two guards (one instance per app).
 */
@Injectable()
export class ApiRateLimiter {
  private readonly log = new Logger(ApiRateLimiter.name);
  private readonly ip: FixedWindowLimiter;
  private readonly user: FixedWindowLimiter;
  private readonly audited = new BoundedDedupe();

  /**
   * @param options   - Limits (env).
   * @param reflector - Reads `@SkipApiRateLimit()`.
   * @param jwt       - Verifies a bearer token to find the tenant of an IP refusal.
   * @param audit     - Records SECURITY.RATE_LIMITED.
   */
  constructor(
    @Inject(API_RATE_LIMIT_OPTIONS) readonly options: ApiRateLimitOptions,
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {
    this.ip = new FixedWindowLimiter(options.ipPerMinute, WINDOW_MS);
    this.user = new FixedWindowLimiter(options.userPerMinute, WINDOW_MS);
  }

  /** @returns true when the route is exempt (`@SkipApiRateLimit()`). */
  isExempt(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(SKIP_API_RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }

  /**
   * Counts the request against the client IP's bucket.
   *
   * @param context - Execution context (HTTP).
   * @throws AppException 429 RATE_LIMITED when over the limit.
   */
  async checkIp(context: ExecutionContext): Promise<void> {
    const req = context.switchToHttp().getRequest<Request>();
    // req.ip is the real client: `trust proxy` = loopback and nginx sends exactly $remote_addr.
    const key = `ip:${req.ip ?? 'unknown'}`;
    const decision = this.ip.hit(key, Date.now());
    if (!decision.allowed) {
      await this.refuse(context, decision, key, 'IP', this.options.ipPerMinute, () =>
        this.tenantFromBearer(req),
      );
    }
  }

  /**
   * Counts the request against the signed-in user's bucket (no-op for public routes).
   *
   * @param context - Execution context (HTTP).
   * @throws AppException 429 RATE_LIMITED when over the limit.
   */
  async checkUser(context: ExecutionContext): Promise<void> {
    const principal = RequestContext.current()?.principal;
    if (!principal) return;
    const key = `user:${principal.userId}`;
    const decision = this.user.hit(key, Date.now());
    if (!decision.allowed) {
      await this.refuse(context, decision, key, 'USER', this.options.userPerMinute, () =>
        Promise.resolve(principal.tenantId),
      );
    }
  }

  private async refuse(
    context: ExecutionContext,
    decision: Extract<FixedWindowDecision, { allowed: false }>,
    key: string,
    scope: Scope,
    limit: number,
    tenantOf: () => Promise<string | null>,
  ): Promise<never> {
    const { retryAfterSeconds } = decision;
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', String(retryAfterSeconds));
    const now = Date.now();
    if (this.audited.shouldRecord(key, Math.max(1, decision.resetAtMs - now), now)) {
      const handler = `${context.getClass().name}.${context.getHandler().name}`;
      try {
        const tenantId = await tenantOf();
        if (tenantId) {
          await this.audit.recordOutcome({
            tenantId,
            action: 'SECURITY.RATE_LIMITED',
            outcome: Outcome.DENIED,
            meta: { handler, scope, limit, windowSeconds: WINDOW_MS / 1000 },
          });
        } else {
          this.log.warn(`API rate limit (${scope}) hit on ${handler} (no identifiable tenant)`);
        }
      } catch (err) {
        // The 429 must still be sent even if auditing fails.
        this.log.error(`Could not audit a rate-limit hit: ${(err as Error).message}`);
      }
    }
    throw new AppException(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.RATE_LIMITED,
      'Too many requests. Please wait a moment and try again.',
      { retryAfterSeconds },
    );
  }

  /**
   * Tenant of a VALID bearer token (signature, issuer, audience, expiry), so a forged token
   * cannot make us write audit rows into another tenant's trail. Only called once per window.
   */
  private async tenantFromBearer(req: Request): Promise<string | null> {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (!match?.[1]) return null;
    try {
      const claims = TenantClaim.safeParse(await this.jwt.verifyAsync<object>(match[1]));
      return claims.success ? claims.data.tid.toLowerCase() : null;
    } catch {
      return null;
    }
  }
}

/** First global guard: the per-IP bucket, before authentication. */
@Injectable()
export class ApiIpRateLimitGuard implements CanActivate {
  /** @param limiter - Shared buckets. */
  constructor(private readonly limiter: ApiRateLimiter) {}

  /**
   * @param context - Execution context.
   * @returns true when within the limit (or exempt).
   * @throws AppException 429 RATE_LIMITED.
   * @sideeffect Audit `SECURITY.RATE_LIMITED` (scope IP, once per window).
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http' || this.limiter.isExempt(context)) return true;
    await this.limiter.checkIp(context);
    return true;
  }
}

/** Global guard after JwtAuthGuard: the per-user bucket. */
@Injectable()
export class ApiUserRateLimitGuard implements CanActivate {
  /** @param limiter - Shared buckets. */
  constructor(private readonly limiter: ApiRateLimiter) {}

  /**
   * @param context - Execution context.
   * @returns true when within the limit (or public / exempt).
   * @throws AppException 429 RATE_LIMITED.
   * @sideeffect Audit `SECURITY.RATE_LIMITED` (scope USER, once per window).
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http' || this.limiter.isExempt(context)) return true;
    await this.limiter.checkUser(context);
    return true;
  }
}
