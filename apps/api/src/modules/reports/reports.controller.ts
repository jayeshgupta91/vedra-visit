/**
 * @file reports.controller.ts
 * @module reports
 *
 *   GET /dashboard/today                      live counters + 7 days     visit.view
 *   GET /reports/summary?from=&to=            report summary             report.view
 *   GET /reports/export?from=&to=&format=xlsx Excel visitor register     report.export (audited)
 *   GET    /reports/saved                     own + shared + tenant-wide report.view
 *   POST   /reports/saved                     create                     report.view  ADMIN.SAVED_REPORT_CREATED
 *   PUT    /reports/saved/:id                 owner / admin              report.view  ADMIN.SAVED_REPORT_UPDATED
 *   DELETE /reports/saved/:id                 owner / admin              report.view  ADMIN.SAVED_REPORT_DELETED
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import {
  type DashboardToday,
  ReportQuerySchema,
  type ReportSummary,
  type SavedReport,
  SavedReportUpsertSchema,
} from '@entrygate/shared';
import type { Response } from 'express';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { HeavyJobGate } from '../../common/concurrency/heavy-job.gate.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { ReportsService } from './reports.service.js';
import { SavedReportsService } from './saved-reports.service.js';

/** Report query (`format` is ignored: xlsx is the only export format; unknown keys are stripped). */
class ReportQueryDto extends createZodDto(ReportQuerySchema) {}
/** Saved report body. */
class SavedReportDto extends createZodDto(SavedReportUpsertSchema) {}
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
  /**
   * @param reports - Service.
   * @param heavy   - One export per tenant at a time (SECURITY_PLAN A4).
   */
  constructor(
    private readonly reports: ReportsService,
    private readonly heavy: HeavyJobGate,
  ) {}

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
   * @throws AppException 429 BUSY_TRY_LATER while another export of the tenant runs.
   * @sideeffect Audit `DATA_ACCESS.REPORT_EXPORTED`.
   */
  @Get('export')
  @RequirePermission('report.export')
  async export(@Query() query: ReportQueryDto, @Res() res: Response): Promise<void> {
    await this.heavy.run('REPORT_EXPORT', () => this.reports.exportXlsx(query, res));
    res.end();
  }
}

/** Saved report definitions (ADR-034). */
@Controller('reports/saved')
@RequirePermission('report.view')
export class SavedReportsController {
  /** @param saved - Service. */
  constructor(private readonly saved: SavedReportsService) {}

  /** @returns Reports the caller may see. */
  @Get()
  async list(): Promise<{ items: SavedReport[] }> {
    return { items: await this.saved.list() };
  }

  /** @returns The new report. */
  @Post()
  create(@Body() body: SavedReportDto): Promise<SavedReport> {
    return this.saved.create(body);
  }

  /** @returns The saved report. */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: SavedReportDto): Promise<SavedReport> {
    return this.saved.update(id, body);
  }

  /** Deletes the report (204). */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', UuidParam) id: string): Promise<void> {
    await this.saved.remove(id);
  }
}
