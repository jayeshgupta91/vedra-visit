/**
 * @file auth-throttler.guard.ts
 * @module auth
 *
 * Rate limits of the auth routes (SYSTEM_DESIGN §10): @nestjs/throttler's guard with the named
 * throttlers of auth-throttlers.ts (login per IP and per account, refresh, logout; A5), with two
 * changes:
 *   - a refusal is answered as `429 RATE_LIMITED` in the standard error shape, with
 *     `details.retryAfterSeconds` (the Retry-After header is set too);
 *   - it is audited as `SECURITY.RATE_LIMITED` in the tenant the request was aimed at, if that
 *     can be told from the body or cookie (login: the slug, or an email or mobile that maps to
 *     exactly one tenant; refresh/logout: the cookie's token). Otherwise it is only logged (ADR-016).
 *     At most one audit row per IP and route per window, so a flood can't flood the trail.
 */
import { type ExecutionContext, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import {
  ErrorCode,
  isEmailLogin,
  normalizeLoginMobile,
  Outcome,
  REFRESH_COOKIE_NAME,
} from '@entrygate/shared';
import type { Request, Response } from 'express';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RefreshTokenCrypto } from './credentials.js';

/** Keeps the dedupe map from growing without bound under a distributed attack. */
const MAX_TRACKED_KEYS = 5_000;

/** Throttler guard for the auth controller with audit and the API error shape. */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  private readonly log = new Logger(AuthThrottlerGuard.name);
  /** Throttler key → time (ms) until which another audit row for it is suppressed. */
  private readonly audited = new Map<string, number>();

  /**
   * @param options - Throttler module options (AuthModule).
   * @param storage - Throttler storage (in-memory; one API process).
   * @param reflector - Nest reflector.
   * @param audit   - Records SECURITY.RATE_LIMITED.
   * @param prisma  - Base client: finds the target tenant of an unauthenticated request.
   * @param tokens  - Hashes the refresh cookie to find its tenant.
   */
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    private readonly tokens: RefreshTokenCrypto,
  ) {
    super(options, storage, reflector);
  }

  /**
   * Audits (once per window) and throws 429 RATE_LIMITED.
   *
   * @param context - Execution context of the refused request.
   * @param detail  - Throttler state (times in seconds).
   * @throws AppException 429 RATE_LIMITED, always.
   */
  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(detail.timeToBlockExpire || detail.timeToExpire),
    );
    // The library names the header after the throttler (`Retry-After-auth`); clients and
    // proxies understand only the standard one.
    const res = context.switchToHttp().getResponse<Response>();
    res.setHeader('Retry-After', String(retryAfterSeconds));
    if (this.shouldAudit(detail.key, retryAfterSeconds)) {
      try {
        await this.auditRateLimit(context, detail);
      } catch (err) {
        // The 429 must still be sent even if auditing fails.
        this.log.error(`Could not audit a rate-limit hit: ${(err as Error).message}`);
      }
    }
    throw new AppException(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.RATE_LIMITED,
      'Too many attempts. Please wait a moment and try again.',
      { retryAfterSeconds },
    );
  }

  private shouldAudit(key: string, windowSeconds: number): boolean {
    const now = Date.now();
    const until = this.audited.get(key);
    if (until !== undefined && until > now) return false;
    if (this.audited.size >= MAX_TRACKED_KEYS) {
      for (const [k, t] of this.audited) if (t <= now) this.audited.delete(k);
      // Still full: everything is fresh, i.e. a very wide attack; skip auditing this one.
      if (this.audited.size >= MAX_TRACKED_KEYS) return false;
    }
    this.audited.set(key, now + windowSeconds * 1000);
    return true;
  }

  private async auditRateLimit(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const req = context.switchToHttp().getRequest<Request>();
    const handler = `${context.getClass().name}.${context.getHandler().name}`;
    const tenantId = await this.targetTenant(req);
    if (!tenantId) {
      this.log.warn(`Rate limit hit on ${handler} (no identifiable tenant)`);
      return;
    }
    await this.audit.recordOutcome({
      tenantId,
      action: 'SECURITY.RATE_LIMITED',
      outcome: Outcome.DENIED,
      meta: {
        handler,
        // ACCOUNT: the per-identifier login limit (the identifier itself is never recorded).
        scope: detail.tracker.startsWith('acct:') ? 'ACCOUNT' : 'IP',
        limit: detail.limit,
        windowSeconds: Math.round(detail.ttl / 1000),
      },
    });
  }

  /**
   * Best-effort tenant of an unauthenticated auth request. The body has not been validated
   * yet (guards run before pipes), so every value is type-checked here.
   */
  private async targetTenant(req: Request): Promise<string | null> {
    const body: unknown = req.body;
    const field = (name: string): string | null => {
      if (typeof body !== 'object' || body === null) return null;
      const value = (body as Record<string, unknown>)[name];
      return typeof value === 'string' && value.length <= 320 ? value.trim().toLowerCase() : null;
    };
    // Cross-tenant lookups by design: they only map the request to the tenant it targeted.
    const slug = field('tenantSlug');
    if (slug) {
      const tenant = await this.prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
      if (tenant) return tenant.id;
    }
    // `login` (email or mobile, ADR-041); `email` is the older body still sent by cached apps.
    const login = field('login') ?? field('email');
    if (login) {
      const mobile = isEmailLogin(login) ? null : normalizeLoginMobile(login);
      if (!isEmailLogin(login) && !mobile) return null;
      const users = await this.prisma.user.findMany({
        where: { ...(mobile ? { phone: mobile } : { email: login }), isActive: true },
        select: { tenantId: true },
        take: 2,
      });
      const [first] = users;
      if (users.length === 1 && first) return first.tenantId;
    }
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const raw = cookies?.[REFRESH_COOKIE_NAME];
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 128) {
      const token = await this.prisma.refreshToken.findUnique({
        where: { tokenHash: this.tokens.hash(raw) },
        select: { tenantId: true },
      });
      if (token) return token.tenantId;
    }
    return null;
  }
}
