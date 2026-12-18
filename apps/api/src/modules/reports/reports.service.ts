/**
 * @file reports.service.ts
 * @module reports
 *
 * Dashboard counters, the report summary and the Excel visitor register (DEMO_PLAN §3,
 * contracts/visits.ts `DashboardToday`, `ReportSummary`).
 *
 * Aggregates run in SQL (`$queryRaw`, parameterised). Raw SQL is not tenant-scoped by the
 * Prisma extension, so every query carries `tenant_id = <context tenant>` and the user's site
 * filter explicitly (CONVENTIONS §4). Day and hour buckets use the site timezone
 * (`AT TIME ZONE`), so "today" and "9 am" mean the gate's local time, not UTC.
 *
 * A "visit" in the counts is an admitted visit (`check_in_at` set): pending, rejected and
 * blocked attempts are not visits on the premises.
 *
 * The export is a sensitive read: `DATA_ACCESS.REPORT_EXPORTED` (filters + row count) is
 * written BEFORE the file is streamed, in its own transaction, so no export leaves unrecorded.
 * Mobile numbers are masked in the file.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import type { DashboardToday, ReportSummary } from '@entrygate/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { siteWhere, visibleSiteIds } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { maskMobile } from '../../common/privacy/pii.js';
import { DEFAULT_TIMEZONE, addDays, localDate, startOfLocalDay } from '../../common/time/zoned.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';

/** Default report range: the last 30 days including today. */
const DEFAULT_RANGE_DAYS = 30;
/** Longest allowed report range (contract). */
const MAX_RANGE_DAYS = 366;
/** Safety cap on exported rows (memory on the 2 GB server, SYSTEM_DESIGN §12). */
const MAX_EXPORT_ROWS = 50_000;

/** A resolved report range. */
export interface ReportRange {
  from: string;
  to: string;
  tz: string;
  start: Date;
  end: Date;
}

/** Dashboard and reports. */
@Injectable()
export class ReportsService {
  /**
   * @param db    - Tenant-scoped client (and its raw query API).
   * @param audit  - Export audit.
   * @param config - Config Core (overstay grace).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /** The site filter fragment for raw SQL (alias `v`). */
  private siteSql(): Prisma.Sql {
    const sites = visibleSiteIds();
    return sites === null ? Prisma.empty : Prisma.sql`AND v.site_id = ANY(${sites}::uuid[])`;
  }

  /** @returns The timezone of the gate's site, else the user's first visible site. */
  async timezone(): Promise<string> {
    const ctx = RequestContext.get();
    const siteId = ctx.siteId ?? visibleSiteIds()?.[0] ?? null;
    const site = await this.db.client.site.findFirst({
      where: siteId ? { id: siteId } : {},
      select: { timezone: true },
    });
    return site?.timezone ?? DEFAULT_TIMEZONE;
  }

  /**
   * `GET /dashboard/today`.
   *
   * @returns Live counters and the last 7 days.
   */
  async today(): Promise<DashboardToday> {
    const tenantId = RequestContext.requireTenantId();
    const tz = await this.timezone();
    const today = localDate(new Date(), tz);
    const dayStart = startOfLocalDay(today, tz);
    const sites = this.siteSql();
    // Grace of the dashboard's site (device gate, else the first visible site). One number for
    // the whole query keeps it a single aggregate; per-site graces only differ on multi-site
    // admin dashboards, where the visit lists still flag each visit with its own site's grace.
    const ctx = RequestContext.get();
    const graceMinutes = await this.config.resolve('visit.overstayGraceMinutes', {
      siteId: ctx.siteId ?? visibleSiteIds()?.[0] ?? null,
    });
    const [counts] = await this.db.client.$queryRaw<
      Array<{ ci: number; co: number; inside: number; pending: number; overstay: number }>
    >(Prisma.sql`
      SELECT count(*) FILTER (WHERE v.check_in_at >= ${dayStart})::int AS ci,
             count(*) FILTER (WHERE v.check_out_at >= ${dayStart})::int AS co,
             count(*) FILTER (WHERE v.status = 'CHECKED_IN')::int AS inside,
             count(*) FILTER (WHERE v.status = 'PENDING_APPROVAL')::int AS pending,
             count(*) FILTER (WHERE v.status = 'CHECKED_IN' AND v.expected_out_at + make_interval(mins => ${graceMinutes}::int) < now())::int AS overstay
        FROM visits v
       WHERE v.tenant_id = ${tenantId}::uuid ${sites}`);
    const last7Days = await this.byDay(tenantId, addDays(today, -6), today, tz);
    return {
      checkedInToday: counts?.ci ?? 0,
      checkedOutToday: counts?.co ?? 0,
      insideNow: counts?.inside ?? 0,
      pendingApproval: counts?.pending ?? 0,
      overstay: counts?.overstay ?? 0,
      last7Days,
    };
  }

  /**
   * Resolves and validates a report range (defaults: the last 30 days).
   *
   * @param query - Optional from/to local dates.
   * @returns The range with UTC bounds.
   * @throws AppException 400 INVALID_RANGE.
   */
  async range(query: { from?: string; to?: string }): Promise<ReportRange> {
    const tz = await this.timezone();
    const to = query.to ?? localDate(new Date(), tz);
    const from = query.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days < 1 || days > MAX_RANGE_DAYS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_RANGE',
        `Choose a date range of 1 to ${MAX_RANGE_DAYS} days with "from" before "to".`,
      );
    }
    return {
      from,
      to,
      tz,
      start: startOfLocalDay(from, tz),
      end: startOfLocalDay(addDays(to, 1), tz),
    };
  }

  /** Admitted visits per local day, every day of the range present (zeros included). */
  private byDay(tenantId: string, from: string, to: string, tz: string) {
    return this.db.client.$queryRaw<Array<{ date: string; visits: number }>>(Prisma.sql`
      SELECT d::date::text AS date, count(v.id)::int AS visits
        FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS d
        LEFT JOIN visits v
          ON v.tenant_id = ${tenantId}::uuid ${this.siteSql()}
         AND v.check_in_at IS NOT NULL
         AND (v.check_in_at AT TIME ZONE ${tz})::date = d::date
       GROUP BY d
       ORDER BY d`);
  }

  /**
   * `GET /reports/summary`.
   *
   * @param query - from/to.
   * @returns Totals, by type/day/hour and the top hosts.
   */
  async summary(query: { from?: string; to?: string }): Promise<ReportSummary> {
    const tenantId = RequestContext.requireTenantId();
    const r = await this.range(query);
    const where = Prisma.sql`v.tenant_id = ${tenantId}::uuid ${this.siteSql()}
      AND v.check_in_at >= ${r.start} AND v.check_in_at < ${r.end}`;
    const [totals, byType, byDay, byHour, topHosts] = await Promise.all([
      this.db.client.$queryRaw<
        Array<{ total: number; unique_visitors: number; avg_minutes: number | null }>
      >(Prisma.sql`
        SELECT count(*)::int AS total,
               count(DISTINCT v.visitor_id)::int AS unique_visitors,
               (avg(extract(epoch FROM v.check_out_at - v.check_in_at) / 60)
                  FILTER (WHERE v.check_out_at IS NOT NULL))::float8 AS avg_minutes
          FROM visits v WHERE ${where}`),
      this.db.client.$queryRaw<
        Array<{ code: string; name: string; color: string; visits: number }>
      >(Prisma.sql`
        SELECT t.code, t.name, t.color, count(*)::int AS visits
          FROM visits v JOIN visitor_types t ON t.id = v.visitor_type_id
         WHERE ${where}
         GROUP BY t.code, t.name, t.color
         ORDER BY visits DESC, t.name`),
      this.byDay(tenantId, r.from, r.to, r.tz),
      this.db.client.$queryRaw<Array<{ hour: number; visits: number }>>(Prisma.sql`
        SELECT h::int AS hour, count(v.id)::int AS visits
          FROM generate_series(0, 23) AS h
          LEFT JOIN visits v
            ON ${where}
           AND extract(hour FROM v.check_in_at AT TIME ZONE ${r.tz})::int = h
         GROUP BY h
         ORDER BY h`),
      this.db.client.$queryRaw<Array<{ name: string; visits: number }>>(Prisma.sql`
        SELECT e.name, count(*)::int AS visits
          FROM visits v JOIN employees e ON e.id = v.host_employee_id
         WHERE ${where}
         GROUP BY e.id, e.name
         ORDER BY visits DESC, e.name
         LIMIT 5`),
    ]);
    const t = totals[0];
    return {
      from: r.from,
      to: r.to,
      totalVisits: t?.total ?? 0,
      uniqueVisitors: t?.unique_visitors ?? 0,
      avgDurationMinutes:
        t?.avg_minutes === null || t?.avg_minutes === undefined ? null : Math.round(t.avg_minutes),
      byType,
      byDay,
      byHour,
      topHosts,
    };
  }

  /**
   * `GET /reports/export`: writes the visitor register as an .xlsx workbook.
   *
   * @param query  - from/to.
   * @param target - HTTP response (headers + body stream).
   * @sideeffect Audit `DATA_ACCESS.REPORT_EXPORTED` (filters + row count) before streaming.
   */
  async exportXlsx(query: { from?: string; to?: string }, target: Response): Promise<void> {
    const r = await this.range(query);
    const rows = await this.db.client.visit.findMany({
      where: { ...siteWhere(), checkInAt: { gte: r.start, lt: r.end } },
      include: {
        visitor: { select: { fullName: true, mobile: true } },
        visitorType: { select: { name: true } },
        host: { select: { name: true, department: true } },
        checkInGate: { select: { name: true } },
        checkOutGate: { select: { name: true } },
      },
      orderBy: { checkInAt: 'asc' },
      take: MAX_EXPORT_ROWS,
    });
    await this.audit.recordOutcome({
      action: 'DATA_ACCESS.REPORT_EXPORTED',
      entity: 'Report',
      entityLabel: 'Visitor register',
      meta: {
        report: 'VISITOR_REGISTER',
        format: 'xlsx',
        from: r.from,
        to: r.to,
        rowCount: rows.length,
      },
    });

    const fmtDate = new Intl.DateTimeFormat('en-IN', {
      timeZone: r.tz,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const fmtTime = new Intl.DateTimeFormat('en-IN', {
      timeZone: r.tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Entry Gate';
    const sheet = workbook.addWorksheet('Visitor register', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Badge no.', key: 'badge', width: 18 },
      { header: 'Date', key: 'date', width: 12 },
      { header: 'In', key: 'in', width: 8 },
      { header: 'Out', key: 'out', width: 8 },
      { header: 'Minutes', key: 'minutes', width: 9 },
      { header: 'Visitor', key: 'visitor', width: 24 },
      { header: 'Mobile', key: 'mobile', width: 13 },
      { header: 'Type', key: 'type', width: 18 },
      { header: 'Host', key: 'host', width: 22 },
      { header: 'Department', key: 'department', width: 16 },
      { header: 'Purpose', key: 'purpose', width: 30 },
      { header: 'Status', key: 'status', width: 13 },
      { header: 'Gate in', key: 'gateIn', width: 14 },
      { header: 'Gate out', key: 'gateOut', width: 14 },
    ];
    sheet.getRow(1).font = { bold: true };
    for (const v of rows) {
      sheet.addRow({
        badge: v.badgeNo ?? '',
        date: v.checkInAt ? fmtDate.format(v.checkInAt) : '',
        in: v.checkInAt ? fmtTime.format(v.checkInAt) : '',
        out: v.checkOutAt ? fmtTime.format(v.checkOutAt) : '',
        minutes:
          v.checkInAt && v.checkOutAt
            ? Math.round((v.checkOutAt.getTime() - v.checkInAt.getTime()) / 60_000)
            : null,
        visitor: v.visitor.fullName,
        mobile: maskMobile(v.visitor.mobile) ?? '',
        type: v.visitorType.name,
        host: v.host.name,
        department: v.host.department ?? '',
        purpose: v.purpose,
        status: v.status,
        gateIn: v.checkInGate?.name ?? '',
        gateOut: v.checkOutGate?.name ?? '',
      });
    }
    target.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    target.setHeader(
      'Content-Disposition',
      `attachment; filename="visitor-register_${r.from}_${r.to}.xlsx"`,
    );
    target.setHeader('Cache-Control', 'private, no-store');
    await workbook.xlsx.write(target);
  }
}
