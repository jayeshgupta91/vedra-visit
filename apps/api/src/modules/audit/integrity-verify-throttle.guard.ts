/**
 * @file integrity-verify-throttle.guard.ts
 * @module audit
 *
 * Rate limit of `POST /audit/integrity/verify` (review n3). Each call re-reads and re-hashes the
 * tenant's whole audit chain and appends two rows, so an unthrottled button (or script) is a
 * cheap way to load the 2 vCPU server. The limit is per TENANT, not per IP or user: the cost is
 * per chain, and two admins clicking at once must not double it.
 *
 * Runs after the global JwtAuthGuard and PermissionGuard (controller guards run after APP_GUARDs),
 * so the tenant is known and only callers with `audit.view` consume the budget. A refusal is
 * `429 RATE_LIMITED` with `details.retryAfterSeconds` and a `Retry-After` header, and is audited
 * as `SECURITY.RATE_LIMITED` at most once per tenant per window (so a flood can't flood the trail).
 * In-memory state: one API process (PM2 fork mode, SYSTEM_DESIGN §12), like the auth limiter.
 */
import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ErrorCode, Outcome } from '@entrygate/shared';
import type { Response } from 'express';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { AuditService } from './audit.service.js';

/**
 * Verifications allowed per tenant per window. A manual check a few times a minute is plenty;
 * the nightly job (step 6) calls AuditService directly and is not limited.
 * TODO(step-6): move to the config registry if a client asks for a different limit.
 */
export const INTEGRITY_VERIFY_RATE_LIMIT = { limit: 3, windowMs: 60_000 } as const;

/** Bounds the tracked keys under a very wide spread of tenants (memory, §12). */
const MAX_TRACKED_KEYS = 5_000;

/** Result of {@link SlidingWindowLimiter.hit}. */
export type LimiterDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Sliding-window counter: at most `limit` accepted hits per key in any `windowMs` interval.
 * Only accepted hits are recorded, so a client that keeps retrying while refused is not locked
 * out longer. Pure (time is passed in) so it is unit-tested without timers.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  /**
   * @param limit    - Accepted hits per window.
   * @param windowMs - Window length in ms.
   */
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /**
   * Records a hit for `key` if it is within the limit.
   *
   * @param key   - What is limited (a tenant id).
   * @param nowMs - Current time in ms.
   * @returns Allowed, or refused with the whole seconds until the oldest hit leaves the window.
   */
  hit(key: string, nowMs: number): LimiterDecision {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > nowMs - this.windowMs);
    const oldest = recent[0];
    if (recent.length >= this.limit && oldest !== undefined) {
      this.hits.set(key, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000)),
      };
    }
    if (!this.hits.has(key) && this.hits.size >= MAX_TRACKED_KEYS) this.prune(nowMs);
    recent.push(nowMs);
    this.hits.set(key, recent);
    return { allowed: true };
  }

  /** Drops keys whose hits are all outside the window. */
  private prune(nowMs: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= nowMs - this.windowMs)) this.hits.delete(key);
    }
  }
}

/** Per-tenant rate limit of the on-demand integrity verification. */
@Injectable()
export class IntegrityVerifyThrottleGuard implements CanActivate {
  private readonly log = new Logger(IntegrityVerifyThrottleGuard.name);
  private readonly limiter = new SlidingWindowLimiter(
    INTEGRITY_VERIFY_RATE_LIMIT.limit,
    INTEGRITY_VERIFY_RATE_LIMIT.windowMs,
  );
  /** Tenant id → time (ms) until which another SECURITY.RATE_LIMITED row is suppressed. */
  private readonly audited = new Map<string, number>();

  /** @param audit - Records SECURITY.RATE_LIMITED. */
  constructor(private readonly audit: AuditService) {}

  /**
   * @param context - Execution context (HTTP).
   * @returns true when the tenant is within the limit.
   * @throws AppException 429 RATE_LIMITED otherwise.
   * @sideeffect Audit `SECURITY.RATE_LIMITED` (once per tenant per window).
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const tenantId = RequestContext.requireTenantId();
    const now = Date.now();
    const decision = this.limiter.hit(tenantId, now);
    if (decision.allowed) return true;

    const { retryAfterSeconds } = decision;
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', String(retryAfterSeconds));
    if ((this.audited.get(tenantId) ?? 0) <= now) {
      if (this.audited.size >= MAX_TRACKED_KEYS) {
        for (const [k, until] of this.audited) if (until <= now) this.audited.delete(k);
      }
      this.audited.set(tenantId, now + retryAfterSeconds * 1000);
      try {
        await this.audit.recordOutcome({
          action: 'SECURITY.RATE_LIMITED',
          outcome: Outcome.DENIED,
          meta: {
            handler: `${context.getClass().name}.${context.getHandler().name}`,
            limit: INTEGRITY_VERIFY_RATE_LIMIT.limit,
            windowSeconds: INTEGRITY_VERIFY_RATE_LIMIT.windowMs / 1000,
          },
        });
      } catch (err) {
        // The 429 must still be sent even if auditing fails.
        this.log.error(`Could not audit a rate-limit hit: ${(err as Error).message}`);
      }
    }
    throw new AppException(
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCode.RATE_LIMITED,
      'The integrity check was run several times just now. Please wait a moment and try again.',
      { retryAfterSeconds },
    );
  }
}
