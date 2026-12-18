/**
 * @file maintenance.module.ts
 * @module maintenance
 *
 * Maintenance jobs (overstay scan, audit verify, photo retention, anonymisation, audit archive,
 * housekeeping) registered with the global SchedulerService on init (ADR-034), plus the audit
 * archive list route.
 */
import { Module } from '@nestjs/common';
import { AuditArchivesController } from './maintenance.controller.js';
import { MaintenanceService } from './maintenance.service.js';

/** Maintenance jobs module. */
@Module({
  controllers: [AuditArchivesController],
  providers: [MaintenanceService],
  exports: [MaintenanceService],
})
export class MaintenanceModule {}
