/**
 * @file audit.controller.ts
 * @module audit
 *
 * Audit integrity endpoints (SYSTEM_DESIGN §8, §11.3), the basis of the step-6 Integrity screen:
 *   GET  /api/v1/audit/integrity         latest checkpoint (or null)          audit.view
 *   POST /api/v1/audit/integrity/verify  verify the chain now, new checkpoint  audit.view
 *                                        (3 per tenant per minute, then 429 RATE_LIMITED)
 * The tenant always comes from the RequestContext (the caller's own tenant).
 */
import { Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import type { AuditIntegrity } from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { HeavyJobGate } from '../../common/concurrency/heavy-job.gate.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AuditService } from './audit.service.js';
import { IntegrityVerifyThrottleGuard } from './integrity-verify-throttle.guard.js';

/** Audit integrity status and on-demand verification. */
@Controller('audit/integrity')
export class AuditController {
  /**
   * @param audit - Chain verification.
   * @param heavy - One verification per tenant at a time (SECURITY_PLAN A4).
   */
  constructor(
    private readonly audit: AuditService,
    private readonly heavy: HeavyJobGate,
  ) {}

  /**
   * @returns The latest checkpoint of the caller's tenant, or null if never verified.
   */
  @Get()
  @RequirePermission('audit.view')
  latest(): Promise<AuditIntegrity | null> {
    return this.audit.latestCheckpoint(RequestContext.requireTenantId());
  }

  /**
   * Runs a verification now ("Verify integrity" button). Rate-limited per tenant (review n3):
   * each run re-hashes the whole chain.
   *
   * @returns The new checkpoint.
   * @throws 429 RATE_LIMITED above INTEGRITY_VERIFY_RATE_LIMIT (`details.retryAfterSeconds`).
   * @sideeffect Writes an audit_checkpoints row and `SYSTEM.AUDIT_CHAIN_VERIFIED`; a refusal
   *             records `SECURITY.RATE_LIMITED` (once per window).
   */
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('audit.view')
  @UseGuards(IntegrityVerifyThrottleGuard)
  verify(): Promise<AuditIntegrity> {
    // One verification per tenant at a time, and it counts as a heavy job (SECURITY_PLAN A4).
    return this.heavy.run('AUDIT_VERIFY', () =>
      this.audit.verifyChain(RequestContext.requireTenantId()),
    );
  }
}
