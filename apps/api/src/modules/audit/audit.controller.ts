/**
 * @file audit.controller.ts
 * @module audit
 *
 * Audit integrity endpoints (SYSTEM_DESIGN §8, §11.3), the basis of the step-6 Integrity screen:
 *   GET  /api/v1/audit/integrity         latest checkpoint (or null)          audit.view
 *   POST /api/v1/audit/integrity/verify  verify the chain now, new checkpoint  audit.view
 * The tenant always comes from the RequestContext (the caller's own tenant).
 */
import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import type { AuditIntegrity } from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AuditService } from './audit.service.js';

/** Audit integrity status and on-demand verification. */
@Controller('audit/integrity')
export class AuditController {
  /** @param audit - Chain verification. */
  constructor(private readonly audit: AuditService) {}

  /**
   * @returns The latest checkpoint of the caller's tenant, or null if never verified.
   */
  @Get()
  @RequirePermission('audit.view')
  latest(): Promise<AuditIntegrity | null> {
    return this.audit.latestCheckpoint(RequestContext.requireTenantId());
  }

  /**
   * Runs a verification now ("Verify integrity" button).
   *
   * @returns The new checkpoint.
   * @sideeffect Writes an audit_checkpoints row and `SYSTEM.AUDIT_CHAIN_VERIFIED`.
   */
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('audit.view')
  verify(): Promise<AuditIntegrity> {
    return this.audit.verifyChain(RequestContext.requireTenantId());
  }
}
