/**
 * @file reports.service.ts
 * @module reports
 *
 * Dashboard counters, the report summary, the visitor register on screen and as Excel, and the
 * choices of the report filters (contracts/visits.ts `DashboardToday`, `Report*`).
 *
 * Aggregates run in SQL (`$queryRaw`, parameterised). Raw SQL is not tenant-scoped by the
 * Prisma extension, so every query carries `tenant_id = <context tenant>` and the user's site
 * filter explicitly (CONVENTIONS §4). Day and hour buckets use the site timezone
 * (`AT TIME ZONE`), so "today" and "9 am" mean the gate's local time, not UTC.
 *
 * A "visit" in the counts is an admitted visit (`check_in_at` set): pending, rejected and
 * blocked attempts are not visits on the premises.
 *
 * Summary, register and Excel take the same filters and build their condition with the one
 * {@link reportWhere} (report-filter.ts) over the same {@link ReportsService.scope}; register and
 * Excel also read the same rows ({@link registerRowsSql}). They cannot disagree.
 *
 * Opening the register is a sensitive read: `DATA_ACCESS.REPORT_VIEWED`, at most once per person
 * and filter set in 10 minutes, so paging and refetching do not flood the trail.
 * The export is one as well: `DATA_ACCESS.REPORT_EXPORTED` (filters + row count) is
 * written BEFORE the file is streamed, in its own transaction, so no export leaves unrecorded.
 * Mobile numbers are in full when the exporter holds `visitor.mobile_view`, masked otherwise
 * (ADR-049; the audit meta records which, as `fullMobiles`). The file is streamed in batches (never built in memory,
 * SECURITY_PLAN A3). The "Met host" column is the time the host confirmed the meeting (ADR-050).
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type DashboardToday,
  type ReportFilterOptions,
  type ReportHosts,
  type ReportQuery,
  type ReportRegisterPage,
  type ReportRegisterQuery,
  type ReportRegisterRow,
  type ReportSummary,
  formatClockTime,
} from '@entrygate/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal, visibleSiteIds } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { maskMobile } from '../../common/privacy/pii.js';
import { DEFAULT_TIMEZONE, addDays, localDate, startOfLocalDay } from '../../common/time/zoned.js';
import { ACCESS_DEDUPE_MS, AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import {
  type ReportScope,
  containsPattern,
  reportAccessKey,
  reportFilterNames,
  reportWhere,
} from './report-filter.js';

/** Default report range: the last 30 days including today. */
const DEFAULT_RANGE_DAYS = 30;
/** Longest allowed report range (contract). */
const MAX_RANGE_DAYS = 366;
/** Safety cap on exported rows (time and file size on the 2 GB server, SYSTEM_DESIGN §12). */
export const MAX_EXPORT_ROWS = 50_000;
/** Rows read from the database per export batch (bounded memory while streaming, A3). */
export const EXPORT_BATCH = 1_000;
/** Hosts offered at a time by the host filter. */
const HOST_CHOICES = 20;

/** A resolved report range. */
export interface ReportRange {
  from: string;
  to: string;
  tz: string;
  start: Date;
  end: Date;
}

/** A visit as listed by the register and the export. */
interface RegisterRow {
  id: string;
  badgeNo: string | null;
  checkInAt: Date;
  checkOutAt: Date | null;
  hostMetAt: Date | null;
  purpose: string;
  status: ReportRegisterRow['status'];
  visitorName: string;
  mobile: string | null;
  typeName: string;
  typeColor: string;
  hostName: string;
  department: string | null;
  siteName: string;
  gateIn: string | null;
  gateOut: string | null;
}

/**
 * Reads register rows. The visits are picked (sorted and cut) before the names are joined, so a
 * page far back in a year of visits does not look up the names of everything before it.
 *
 * @param where - Condition on `visits v`.
 * @param order - `ASC` = oldest first (export), `DESC` = newest first (screen); the id breaks ties.
 * @param limit - Most rows to return.
 * @param offset - Rows to skip.
 * @returns The query; every foreign key joined stays inside the visit's tenant.
 */
function registerRowsSql(
  where: Prisma.Sql,
  order: 'ASC' | 'DESC',
  limit: number,
  offset = 0,
): Prisma.Sql {
  const orderBy =
    order === 'ASC'
      ? Prisma.sql`ORDER BY v.check_in_at ASC, v.id ASC`
      : Prisma.sql`ORDER BY v.check_in_at DESC, v.id DESC`;
  return Prisma.sql`
    SELECT v.id, v.badge_no AS "badgeNo", v.check_in_at AS "checkInAt",
           v.check_out_at AS "checkOutAt", v.host_met_at AS "hostMetAt", v.purpose, v.status,
           vr.full_name AS "visitorName", vr.mobile, t.name AS "typeName", t.color AS "typeColor",
           e.name AS "hostName", e.department, s.name AS "siteName", gi.name AS "gateIn",
           go.name AS "gateOut"
      FROM (SELECT v.* FROM visits v WHERE ${where} ${orderBy}
             LIMIT ${limit}::int OFFSET ${offset}::int) v
      JOIN visitors vr ON vr.id = v.visitor_id
      JOIN visitor_types t ON t.id = v.visitor_type_id
      JOIN employees e ON e.id = v.host_employee_id
      JOIN sites s ON s.id = v.site_id
      LEFT JOIN gates gi ON gi.id = v.check_in_gate_id
      LEFT JOIN gates go ON go.id = v.check_out_gate_id
     ${orderBy}`;
}

/** Whole minutes on site, null while the visitor is inside. */
const minutesOnSite = (v: RegisterRow): number | null =>
  v.checkOutAt ? Math.round((v.checkOutAt.getTime() - v.checkInAt.getTime()) / 60_000) : null;

/** Dashboard and reports. */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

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

  /**
   * @param chosenSiteId - Site picked in the report filter: its days are its own local days.
   * @returns The timezone of the chosen site, else the gate's site, else the user's first
   *          visible site.
   */
  async timezone(chosenSiteId?: string): Promise<string> {
    const ctx = RequestContext.get();
    const visible = visibleSiteIds();
    // A site the caller may not see matches no visits; it must not reveal its timezone either.
    const chosen = chosenSiteId && (visible?.includes(chosenSiteId) ?? true) ? chosenSiteId : null;
    const siteId = chosen ?? ctx.siteId ?? visible?.[0] ?? null;
    const site = await this.db.client.site.findFirst({
      where: siteId ? { id: siteId } : {},
      // Always the same "first site", so two reports of one screen use the same days.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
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
    const firstDay = addDays(today, -6);
    const last7Days = await this.byDay(
      Prisma.sql`v.tenant_id = ${tenantId}::uuid ${sites}
        AND v.check_in_at >= ${startOfLocalDay(firstDay, tz)}
        AND v.check_in_at < ${startOfLocalDay(addDays(today, 1), tz)}`,
      firstDay,
      today,
      tz,
    );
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
   * @param query - Optional from/to local dates, and the chosen site (its timezone).
   * @returns The range with UTC bounds.
   * @throws AppException 400 INVALID_RANGE.
   */
  async range(query: Pick<ReportQuery, 'from' | 'to' | 'siteId'>): Promise<ReportRange> {
    const tz = await this.timezone(query.siteId);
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

  /**
   * What the caller may see in a report over a period: the input of {@link reportWhere} next to
   * the filters.
   *
   * @param r   - The period.
   * @param now - Visits are listed up to this moment, so a running export and its audited row
   *              count agree.
   */
  private scope(r: ReportRange, now: Date): ReportScope {
    return {
      tenantId: RequestContext.requireTenantId(),
      siteIds: visibleSiteIds(),
      // Full numbers only with visitor.mobile_view (ADR-049, ADR-053); masked otherwise.
      fullMobiles: requirePrincipal().permissions.has('visitor.mobile_view'),
      start: r.start,
      end: r.end < now ? r.end : now,
    };
  }

  /** Number of visits a condition matches. */
  private async count(where: Prisma.Sql): Promise<number> {
    const [row] = await this.db.client.$queryRaw<Array<{ n: number }>>(
      Prisma.sql`SELECT count(*)::int AS n FROM visits v WHERE ${where}`,
    );
    return row?.n ?? 0;
  }

  /** Matching visits per local day, every day from `from` to `to` present (zeros included). */
  private byDay(where: Prisma.Sql, from: string, to: string, tz: string) {
    return this.db.client.$queryRaw<Array<{ date: string; visits: number }>>(Prisma.sql`
      SELECT d::date::text AS date, coalesce(c.visits, 0)::int AS visits
        FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS d
        LEFT JOIN (SELECT (v.check_in_at AT TIME ZONE ${tz})::date AS day, count(*) AS visits
                     FROM visits v WHERE ${where}
                    GROUP BY 1) c ON c.day = d::date
       ORDER BY d`);
  }

  /**
   * `GET /reports/summary`.
   *
   * @param query - Period and filters.
   * @returns Totals, by type/day/hour and the top hosts.
   */
  async summary(query: ReportQuery): Promise<ReportSummary> {
    const r = await this.range(query);
    const where = reportWhere(query, this.scope(r, new Date()));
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
      this.byDay(where, r.from, r.to, r.tz),
      this.db.client.$queryRaw<Array<{ hour: number; visits: number }>>(Prisma.sql`
        SELECT h::int AS hour, coalesce(c.visits, 0)::int AS visits
          FROM generate_series(0, 23) AS h
          LEFT JOIN (SELECT extract(hour FROM v.check_in_at AT TIME ZONE ${r.tz})::int AS hour,
                            count(*) AS visits
                       FROM visits v WHERE ${where}
                      GROUP BY 1) c ON c.hour = h
         ORDER BY h`),
      this.db.client.$queryRaw<Array<{ id: string; name: string; visits: number }>>(Prisma.sql`
        SELECT e.id, e.name, count(*)::int AS visits
          FROM visits v JOIN employees e ON e.id = v.host_employee_id
         WHERE ${where}
         GROUP BY e.id, e.name
         ORDER BY visits DESC, e.name, e.id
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
   * `GET /reports/register`: one page of the visitor register, newest check-in first.
   *
   * @param query - Period, filters and page.
   * @returns The page and the total number of matching visits.
   * @throws AppException 400 INVALID_RANGE.
   * @sideeffect Queues `DATA_ACCESS.REPORT_VIEWED` (period, filter names, total, `fullMobiles`).
   */
  async register(query: ReportRegisterQuery): Promise<ReportRegisterPage> {
    const r = await this.range(query);
    const scope = this.scope(r, new Date());
    const where = reportWhere(query, scope);
    const { page, pageSize } = query;
    const [total, rows] = await Promise.all([
      this.count(where),
      this.db.client.$queryRaw<RegisterRow[]>(
        registerRowsSql(where, 'DESC', pageSize, (page - 1) * pageSize),
      ),
    ]);
    this.audit.recordAccess(
      {
        action: 'DATA_ACCESS.REPORT_VIEWED',
        entity: 'Report',
        entityLabel: 'Visitor register',
        meta: {
          report: 'VISITOR_REGISTER',
          from: r.from,
          to: r.to,
          filters: reportFilterNames(query),
          total,
          fullMobiles: scope.fullMobiles,
        },
      },
      {
        dedupeMs: ACCESS_DEDUPE_MS,
        dedupeKey: `register:${r.from}:${r.to}:${reportAccessKey(query)}`,
      },
    );
    return {
      timezone: r.tz,
      total,
      page,
      pageSize,
      items: rows.map((v) => ({
        id: v.id,
        badgeNo: v.badgeNo,
        checkInAt: v.checkInAt.toISOString(),
        checkOutAt: v.checkOutAt?.toISOString() ?? null,
        minutes: minutesOnSite(v),
        visitorName: v.visitorName,
        mobile: scope.fullMobiles ? v.mobile : maskMobile(v.mobile),
        typeName: v.typeName,
        typeColor: v.typeColor,
        hostName: v.hostName,
        department: v.department,
        purpose: v.purpose,
        status: v.status,
        siteName: v.siteName,
        gateIn: v.gateIn,
        gateOut: v.gateOut,
        hostMetAt: v.hostMetAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * Hosts of the caller's reports: people whose home site the caller may see, and people who
   * received a visitor at one of the caller's sites (a host may do so away from home).
   */
  private hostWhere(): Prisma.EmployeeWhereInput {
    const sites = visibleSiteIds();
    if (sites === null) return {};
    return {
      OR: [
        { siteId: { in: sites } },
        { hostedVisits: { some: { siteId: { in: sites }, checkInAt: { not: null } } } },
      ],
    };
  }

  /**
   * `GET /reports/filter-options`: the choices of the filter lists. Deactivated sites and types
   * are included, because reports look back.
   *
   * @returns The caller's sites, the visitor types and the departments of the caller's hosts.
   */
  async filterOptions(): Promise<ReportFilterOptions> {
    const visible = visibleSiteIds();
    const [sites, types, departments] = await Promise.all([
      this.db.client.site.findMany({
        where: visible === null ? {} : { id: { in: visible } },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      this.db.client.visitorType.findMany({
        select: { code: true, name: true, color: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.db.client.employee.findMany({
        where: { AND: [{ department: { not: null } }, this.hostWhere()] },
        distinct: ['department'],
        select: { department: true },
      }),
    ]);
    const names = new Set(departments.map((d) => d.department?.trim() ?? '').filter(Boolean));
    return { sites, types, departments: [...names].sort((x, y) => x.localeCompare(y)) };
  }

  /**
   * `GET /reports/hosts`: hosts for the filter's search box, inactive ones included.
   *
   * @param query - Part of a name, or the id of a host already chosen (to show the name).
   * @returns Up to 20 hosts by name.
   */
  async hosts(query: { q?: string; id?: string }): Promise<ReportHosts> {
    const items = await this.db.client.employee.findMany({
      where: {
        AND: [
          this.hostWhere(),
          query.id ? { id: query.id } : {},
          // Prisma adds the surrounding %, but does not escape the text itself.
          query.q
            ? { name: { contains: containsPattern(query.q).slice(1, -1), mode: 'insensitive' } }
            : {},
        ],
      },
      select: { id: true, name: true, department: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: HOST_CHOICES,
    });
    return { items };
  }

  /**
   * `GET /reports/export`: streams the visitor register as an .xlsx workbook.
   *
   * Memory (SECURITY_PLAN A3): the API heap is capped at 256 MB on the shared server, so the
   * workbook is never built in memory. Rows are read in keyset-ordered batches of
   * {@link EXPORT_BATCH} and written through ExcelJS's streaming writer, each row committed (and
   * flushed to the response) as soon as it is written. The row set is frozen when the export
   * starts (`checkInAt` before that moment), so the audited row count matches the file.
   *
   * @param query  - Period and filters.
   * @param target - HTTP response (headers + body stream).
   * @sideeffect Audit `DATA_ACCESS.REPORT_EXPORTED` (period, filter names, row count, `fullMobiles`) before
   *             streaming.
   */
  async exportXlsx(query: ReportQuery, target: Response): Promise<void> {
    const r = await this.range(query);
    const timeFormat = await this.config.resolve('i18n.timeFormat', {});
    const scope = this.scope(r, new Date());
    const where = reportWhere(query, scope);
    const rowCount = Math.min(await this.count(where), MAX_EXPORT_ROWS);
    const { fullMobiles } = scope;
    await this.audit.recordOutcome({
      action: 'DATA_ACCESS.REPORT_EXPORTED',
      entity: 'Report',
      entityLabel: 'Visitor register',
      meta: {
        report: 'VISITOR_REGISTER',
        format: 'xlsx',
        from: r.from,
        to: r.to,
        filters: reportFilterNames(query),
        rowCount,
        // A flag only: the file's contents never go into the audit trail.
        fullMobiles,
      },
    });

    const fmtDate = new Intl.DateTimeFormat('en-IN', {
      timeZone: r.tz,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const time = (at: Date | null) => (at ? formatClockTime(at, timeFormat, r.tz) : '');
    target.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    target.setHeader(
      'Content-Disposition',
      `attachment; filename="visitor-register_${r.from}_${r.to}.xlsx"`,
    );
    target.setHeader('Cache-Control', 'private, no-store');

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: target,
      useStyles: true,
      useSharedStrings: false,
    });
    workbook.creator = 'Entry Gate';
    const sheet = workbook.addWorksheet('Visitor register', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Badge no.', key: 'badge', width: 18 },
      { header: 'Date', key: 'date', width: 12 },
      { header: 'In', key: 'in', width: 10 },
      { header: 'Out', key: 'out', width: 10 },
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
      // ADR-050: when the host confirmed the meeting; blank = not confirmed (or the setting off).
      { header: 'Met host', key: 'metHost', width: 10 },
      // New columns go to the end: people have sheets and macros built on this order.
      { header: 'Site', key: 'site', width: 20 },
    ];
    const header = sheet.getRow(1);
    header.font = { bold: true };
    header.commit();
    try {
      for await (const batch of this.exportBatches(where, rowCount)) {
        for (const v of batch) {
          sheet
            .addRow({
              badge: v.badgeNo ?? '',
              date: fmtDate.format(v.checkInAt),
              in: time(v.checkInAt),
              out: time(v.checkOutAt),
              minutes: minutesOnSite(v),
              visitor: v.visitorName,
              mobile: (fullMobiles ? v.mobile : maskMobile(v.mobile)) ?? '',
              type: v.typeName,
              host: v.hostName,
              department: v.department ?? '',
              purpose: v.purpose,
              status: v.status,
              gateIn: v.gateIn ?? '',
              gateOut: v.gateOut ?? '',
              metHost: time(v.hostMetAt),
              site: v.siteName,
            })
            .commit();
        }
      }
      sheet.commit();
      await workbook.commit();
    } catch (err) {
      // Headers are already sent: the error filter can't answer any more. Cut the connection so
      // the client sees a failed download rather than a silently truncated file.
      this.logger.error(`Report export failed mid-stream: ${(err as Error).message}`);
      target.destroy(err as Error);
    }
  }

  /**
   * Reads the export rows oldest first in batches, by keyset (checkInAt, id), so rows with the
   * same check-in time are neither skipped nor repeated at a batch boundary.
   *
   * @param where - The report's condition.
   * @param limit - Rows to read in total (the audited row count).
   */
  private async *exportBatches(where: Prisma.Sql, limit: number) {
    let after: { checkInAt: Date; id: string } | null = null;
    let remaining = limit;
    while (remaining > 0) {
      const keyset: Prisma.Sql = after
        ? Prisma.sql`AND (v.check_in_at, v.id) > (${after.checkInAt}, ${after.id}::uuid)`
        : Prisma.empty;
      const take = Math.min(EXPORT_BATCH, remaining);
      const rows: RegisterRow[] = await this.db.client.$queryRaw<RegisterRow[]>(
        registerRowsSql(Prisma.sql`${where} ${keyset}`, 'ASC', take),
      );
      if (rows.length === 0) return;
      yield rows;
      remaining -= rows.length;
      const last = rows.at(-1);
      if (!last || rows.length < take) return;
      after = { checkInAt: last.checkInAt, id: last.id };
    }
  }
}
