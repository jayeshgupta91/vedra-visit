/**
 * @file reports.controller.ts
 * @module reports
 *
 *   GET /dashboard/today                      live counters + 7 days     visit.view
 *   GET /reports/summary?from=&to=            report summary             report.view
 *   GET /reports/export?from=&to=&format=xlsx Excel visitor register     report.export (audited)
 */
import { Controller, Get, Query, Res } from '@nestjs/common';
import { type DashboardToday, ReportQuerySchema, type ReportSummary } from '@entrygate/shared';
import type { Response } from 'express';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { ReportsService } from './reports.service.js';

/** Report query (`format` is ignored: xlsx is the only export format; unknown keys are stripped). */
class ReportQueryDto extends createZodDto(ReportQuerySchema) {}
/** Dashboard. */
@Controller('dashboard')
export class DashboardController {
  /** @param reports - Service. */
  constructor(private readonly reports: ReportsService) {}

  /** @returns Today's counters. */
  @Get('today')
  @RequirePermission('visit.view')
  today(): Promise<DashboardToday> {
    return this.reports.today();
  }
}

/** Reports. */
@Controller('reports')
export class ReportsController {
  /** @param reports - Service. */
  constructor(private readonly reports: ReportsService) {}

  /**
   * @param query - from/to (default: last 30 days).
   * @returns The summary.
   */
  @Get('summary')
  @RequirePermission('report.view')
  summary(@Query() query: ReportQueryDto): Promise<ReportSummary> {
    return this.reports.summary(query);
  }

  /**
   * @param query - from/to.
   * @param res   - Response the workbook is written to.
   * @sideeffect Audit `DATA_ACCESS.REPORT_EXPORTED`.
   */
  @Get('export')
  @RequirePermission('report.export')
  async export(@Query() query: ReportQueryDto, @Res() res: Response): Promise<void> {
    await this.reports.exportXlsx(query, res);
    res.end();
  }
}
