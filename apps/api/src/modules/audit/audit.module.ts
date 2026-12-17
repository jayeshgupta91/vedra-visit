/**
 * @file audit.module.ts
 * @module audit
 *
 * Global module providing AuditService (every feature module records audit events, so it is
 * global instead of imported everywhere), the integrity endpoints and the log viewer.
 */
import { Global, Module } from '@nestjs/common';
import { AuditLogController } from './audit-log.controller.js';
import { AuditLogService } from './audit-log.service.js';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

/** Audit trail writer, verifier and integrity endpoints. */
@Global()
@Module({
  controllers: [AuditController, AuditLogController],
  providers: [AuditService, AuditLogService],
  exports: [AuditService],
})
export class AuditModule {}
