/**
 * @file reports.controller.ts
 * @module reports
 *
 *   GET /dashboard/today                      live counters + 7 days     visit.view
 *   GET /reports/summary                      report summary             report.view
 *   GET /reports/register                     register, page by page     report.view   (audited)
 *   GET /reports/export                       Excel visitor register     report.export (audited)
 *       summary, register and export take the same filters (`ReportQuerySchema`)
 *   GET /reports/filter-options               sites, types, departments  report.view
 *   GET /reports/hosts?q=&id=                 hosts for the filter       report.view
 *   GET    /reports/saved                     own + shared + tenant-wide report.view
 *   POST   /reports/saved                     create                     report.view  ADMIN.SAVED_REPORT_CREATED
 *   PUT    /reports/saved/:id                 owner / admin              report.view  ADMIN.SAVED_REPORT_UPDATED
 *   DELETE /reports/saved/:id                 owner / admin              report.view  ADMIN.SAVED_REPORT_DELETED
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import {
  type DashboardToday,
  type ReportFilterOptions,
  ReportHostQuerySchema,
  type ReportHosts,
  ReportQuerySchema,
  type ReportRegisterPage,
  ReportRegisterQuerySchema,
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
/** Register query: the report filters plus the page. */
class ReportRegisterQueryDto extends createZodDto(ReportRegisterQuerySchema) {}
/** Host search of the report filter. */
class ReportHostQueryDto extends createZodDto(ReportHostQuerySchema) {}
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
   * @param query - Period (default: last 30 days) and filters.
   * @returns The summary.
   */
  @Get('summary')
  @RequirePermission('report.view')
  summary(@Query() query: ReportQueryDto): Promise<ReportSummary> {
    return this.reports.summary(query);
  }

  /**
   * @param query - Period, filters, page and page size.
   * @returns One page of the visitor register, newest check-in first.
   * @sideeffect Audit `DATA_ACCESS.REPORT_VIEWED` (deduplicated).
   */
  @Get('register')
  @RequirePermission('report.view')
  register(@Query() query: ReportRegisterQueryDto): Promise<ReportRegisterPage> {
    return this.reports.register(query);
  }

  /** @returns The choices of the report filters (the caller's sites only). */
  @Get('filter-options')
  @RequirePermission('report.view')
  filterOptions(): Promise<ReportFilterOptions> {
    return this.reports.filterOptions();
  }

  /**
   * @param query - Part of a name, or a host's id.
   * @returns Up to 20 hosts.
   */
  @Get('hosts')
  @RequirePermission('report.view')
  hosts(@Query() query: ReportHostQueryDto): Promise<ReportHosts> {
    return this.reports.hosts(query);
  }

  /**
   * @param query - Period and filters.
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
