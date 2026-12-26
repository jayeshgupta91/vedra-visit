/**
 * @file reports.module.ts
 * @module reports
 *
 * Dashboard counters, report summary, visitor register (screen and Excel) and saved report
 * definitions (ADR-034).
 */
import { Module } from '@nestjs/common';
import { DashboardController, ReportsController, SavedReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';
import { SavedReportsService } from './saved-reports.service.js';

/** Reports module. */
@Module({
  controllers: [DashboardController, ReportsController, SavedReportsController],
  providers: [ReportsService, SavedReportsService],
})
export class ReportsModule {}
