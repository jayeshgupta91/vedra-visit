/**
 * @file maintenance.controller.ts
 * @module maintenance
 *
 * Read route of the audit archives written by the AUDIT_ARCHIVE job (contracts/jobs.ts,
 * ADR-034). Running jobs on demand is `POST /admin/jobs/:type/run` (scheduler module).
 *
 *   GET /admin/audit-archives   audit.view → { items: AuditArchiveItem[] }
 */
import { Controller, Get } from '@nestjs/common';
import type { AuditArchiveItem } from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { MaintenanceService } from './maintenance.service.js';

/** Audit archive list. */
@Controller('admin/audit-archives')
@RequirePermission('audit.view')
export class AuditArchivesController {
  /** @param maintenance - Service. */
  constructor(private readonly maintenance: MaintenanceService) {}

  /** @returns Archives, newest first (manifest fields only; files stay on the server). */
  @Get()
  async list(): Promise<{ items: AuditArchiveItem[] }> {
    return { items: await this.maintenance.listArchives() };
  }
}
