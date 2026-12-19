/**
 * @file audit-log.controller.ts
 * @module audit
 *
 *   GET /audit/logs?from&to&category&action&actorId&q&cursor&limit  filtered log, newest first  audit.view
 *   GET /audit/entity/:entity/:id                           one entity's timeline        audit.view
 *   GET /audit/export?from&to&category&action&actorId&q&format     csv/xlsx download           audit.export
 * Both views are audited (`DATA_ACCESS.AUDIT_TRAIL_VIEWED`); the export writes
 * `DATA_ACCESS.AUDIT_EXPORTED` before the file is sent (ADR-026).
 */
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { AuditExportQuerySchema, AuditLogQuerySchema, type AuditLogPage } from '@entrygate/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { HeavyJobGate } from '../../common/concurrency/heavy-job.gate.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { AuditLogService } from './audit-log.service.js';

/** Log query. */
class AuditLogQueryDto extends createZodDto(AuditLogQuerySchema) {}
/** Export query (from/to required, format csv|xlsx). */
class AuditExportQueryDto extends createZodDto(AuditExportQuerySchema) {}

/** Entity names are PascalCase identifiers (`Visit`, `VisitorType`, `User`…). */
export const ENTITY_PARAM_PIPE = new ZodValidationPipe(
  z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
);
/** Entity ids are uuids or other short keys (text column). */
export const ENTITY_ID_PARAM_PIPE = new ZodValidationPipe(z.string().min(1).max(80));

/** Audit log viewer. */
@Controller('audit')
@RequirePermission('audit.view')
export class AuditLogController {
  /**
   * @param logs  - Service.
   * @param heavy - One audit export per tenant at a time (SECURITY_PLAN A4).
   */
  constructor(
    private readonly logs: AuditLogService,
    private readonly heavy: HeavyJobGate,
  ) {}

  /**
   * @param query - Filters + cursor.
   * @returns One page.
   */
  @Get('logs')
  list(@Query() query: AuditLogQueryDto): Promise<AuditLogPage> {
    return this.logs.list(query);
  }

  /**
   * @param entity - Entity type.
   * @param id     - Entity id.
   * @returns The full timeline, oldest first.
   */
  @Get('entity/:entity/:id')
  entity(
    @Param('entity', ENTITY_PARAM_PIPE) entity: string,
    @Param('id', ENTITY_ID_PARAM_PIPE) id: string,
  ): Promise<AuditLogPage> {
    return this.logs.entity(entity, id);
  }

  /**
   * Downloads the filtered trail. Needs `audit.export` only (the method-level decorator
   * overrides the class-level `audit.view`, as the contract names one permission).
   *
   * @param query - Filters + format.
   * @param res   - Response the file is streamed to.
   * @throws AppException 429 BUSY_TRY_LATER while another audit export of the tenant runs (A4).
   * @sideeffect Audit `DATA_ACCESS.AUDIT_EXPORTED` before streaming.
   */
  @Get('export')
  @RequirePermission('audit.export')
  async export(@Query() query: AuditExportQueryDto, @Res() res: Response): Promise<void> {
    await this.heavy.run('AUDIT_EXPORT', () => this.logs.export(query, res));
  }
}
