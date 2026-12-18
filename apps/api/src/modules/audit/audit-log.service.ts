/**
 * @file audit-log.service.ts
 * @module audit
 *
 * Read side of the audit trail for the viewer (DEMO_PLAN §3, contracts/visits.ts
 * `AuditLogPage`): the filtered, cursor-paged log and the timeline of one entity (e.g. a visit).
 * Reads go through the tenant-scoped client, so only the caller's tenant is visible. Viewing the
 * trail is itself a sensitive read (`DATA_ACCESS.AUDIT_TRAIL_VIEWED`, batched); the free-text
 * search term is not copied into that record (it may be a name or a mobile number).
 *
 * Rows never contain personal data values (§11.4), so they are returned as stored, except the
 * user agent and the hash fields, which the viewer does not need.
 *
 * Export (`GET /audit/export`, `audit.export`, ADR-026): the same filters as the viewer, at most
 * 366 days (400 INVALID_RANGE) and 100 000 rows (413 EXPORT_TOO_LARGE), oldest first by seq, as
 * CSV or xlsx with every hashed column (audit-export.ts). The row set is frozen at the chain head
 * read before counting, so the file holds exactly the counted rows even while new events arrive.
 * `DATA_ACCESS.AUDIT_EXPORTED` (filters, format, row count; not the search text) is written in
 * its own transaction BEFORE the first byte is sent, so no export leaves unrecorded. Rows are read
 * and written in batches, so a large export doesn't hold 100 000 rows in memory.
 */
import { once } from 'node:events';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { AuditExportQuery, AuditLogItem, AuditLogPage } from '@entrygate/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { DEFAULT_TIMEZONE, addDays, startOfLocalDay } from '../../common/time/zoned.js';
import {
  AUDIT_EXPORT_COLUMNS,
  AUDIT_EXPORT_MAX_DAYS,
  AUDIT_EXPORT_MAX_ROWS,
  type AuditExportRecord,
  CSV_BOM,
  auditExportFileName,
  csvLine,
  rangeDays,
  toAuditExportRecord,
} from './audit-export.js';
import { ACCESS_DEDUPE_MS, AuditService } from './audit.service.js';

/** Max records of one entity timeline. */
const TIMELINE_LIMIT = 500;
/** Rows read per export batch (bounded memory while streaming). */
const EXPORT_BATCH = 2_000;

/** Filters of `GET /audit/logs` (validated by the controller). */
export interface AuditLogFilters {
  from?: string;
  to?: string;
  category?: string;
  action?: string;
  /** Only records made by this user (`GET /audit/logs?actorId=`, ADR-034). */
  actorId?: string;
  q?: string;
  cursor?: string;
  limit: number;
}

type Row = Prisma.AuditLogGetPayload<object>;

/** The viewer/export filters that shape the WHERE clause. */
type FilterInput = Pick<AuditLogFilters, 'from' | 'to' | 'category' | 'action' | 'actorId' | 'q'>;

/** Audit log viewer queries. */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  /**
   * @param db    - Tenant-scoped client.
   * @param audit - Records the view.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `GET /audit/logs`: newest first, cursor = the last `seq` of the previous page.
   *
   * @param f - Filters.
   * @returns One page and the next cursor (null at the end).
   * @sideeffect Queues `DATA_ACCESS.AUDIT_TRAIL_VIEWED` (first page only, to avoid one record
   *             per scroll).
   */
  async list(f: AuditLogFilters): Promise<AuditLogPage> {
    const tz = await this.timezone();
    const cursor = f.cursor && /^\d+$/.test(f.cursor) ? BigInt(f.cursor) : null;
    const q = f.q?.trim();
    const where: Prisma.AuditLogWhereInput = {
      ...this.filterWhere(f, tz),
      ...(cursor !== null ? { seq: { lt: cursor } } : {}),
    };
    const rows = await this.db.client.auditLog.findMany({
      where,
      orderBy: { seq: 'desc' },
      take: f.limit,
    });
    if (cursor === null) {
      const meta = {
        from: f.from ?? null,
        to: f.to ?? null,
        category: f.category ?? null,
        action: f.action ?? null,
        actorId: f.actorId ?? null,
        hasQuery: !!q,
      };
      // Same filters again within 10 minutes (a refresh, coming back to the page) is one record;
      // a different filter is a different look at the trail and is recorded.
      this.audit.recordAccess(
        {
          action: 'DATA_ACCESS.AUDIT_TRAIL_VIEWED',
          entity: 'AuditLog',
          entityLabel: 'Audit log',
          meta,
        },
        { dedupeMs: ACCESS_DEDUPE_MS, dedupeKey: `list:${JSON.stringify(meta)}` },
      );
    }
    const items = await this.toItems(rows);
    const last = rows.at(-1);
    return { items, nextCursor: rows.length === f.limit && last ? last.seq.toString() : null };
  }

  /**
   * `GET /audit/entity/:entity/:id`: every record of one entity, oldest first.
   *
   * @param entity - Entity type, e.g. `Visit`.
   * @param id     - Entity id.
   * @returns The timeline (`nextCursor` always null).
   * @sideeffect Queues `DATA_ACCESS.AUDIT_TRAIL_VIEWED` for that entity.
   */
  async entity(entity: string, id: string): Promise<AuditLogPage> {
    const rows = await this.db.client.auditLog.findMany({
      where: { entity, entityId: id },
      orderBy: { seq: 'asc' },
      take: TIMELINE_LIMIT,
    });
    // Once per person and entity per 10 minutes (re-opening the same history).
    this.audit.recordAccess(
      {
        action: 'DATA_ACCESS.AUDIT_TRAIL_VIEWED',
        entity,
        entityId: id,
        entityLabel: rows.at(-1)?.entityLabel ?? `${entity} timeline`,
        meta: { timeline: true, rowCount: rows.length },
      },
      { dedupeMs: ACCESS_DEDUPE_MS, dedupeKey: `${entity}:${id}` },
    );
    return { items: await this.toItems(rows), nextCursor: null };
  }

  /**
   * `GET /audit/export`: streams the filtered trail as CSV or xlsx.
   *
   * @param f      - Validated query (from/to required).
   * @param target - HTTP response (headers + body).
   * @throws AppException 400 INVALID_RANGE, 413 EXPORT_TOO_LARGE (before anything is sent).
   * @sideeffect Audit `DATA_ACCESS.AUDIT_EXPORTED` (own transaction) before streaming.
   */
  async export(f: AuditExportQuery, target: Response): Promise<void> {
    const days = rangeDays(f.from, f.to);
    if (days < 1 || days > AUDIT_EXPORT_MAX_DAYS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_RANGE',
        `Choose a date range of 1 to ${AUDIT_EXPORT_MAX_DAYS} days with "from" before "to".`,
      );
    }
    const tz = await this.timezone();
    // Freeze the row set at the current chain head: records appended while we stream (including
    // this export's own AUDIT_EXPORTED row) are not in the file, so rowCount stays exact.
    const head = await this.db.client.auditLog.findFirst({
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    const base = this.filterWhere(f, tz);
    const rowCount = head
      ? await this.db.client.auditLog.count({ where: { ...base, seq: { lte: head.seq } } })
      : 0;
    if (rowCount > AUDIT_EXPORT_MAX_ROWS) {
      throw new AppException(
        HttpStatus.PAYLOAD_TOO_LARGE,
        'EXPORT_TOO_LARGE',
        `This export has ${rowCount} records; the limit is ${AUDIT_EXPORT_MAX_ROWS}. ` +
          'Choose a shorter period or add a filter.',
        { rowCount, limit: AUDIT_EXPORT_MAX_ROWS },
      );
    }
    await this.audit.recordOutcome({
      action: 'DATA_ACCESS.AUDIT_EXPORTED',
      entity: 'AuditLog',
      entityLabel: 'Audit trail export',
      meta: {
        format: f.format,
        from: f.from,
        to: f.to,
        category: f.category ?? null,
        action: f.action ?? null,
        actorId: f.actorId ?? null,
        // The search text may be a name or a mobile number: record only that there was one.
        hasQuery: !!f.q?.trim(),
        rowCount,
      },
    });

    const fmtLocal = new Intl.DateTimeFormat('sv-SE', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const localTime = (at: Date) => fmtLocal.format(at);
    const fileName = auditExportFileName(f.from, f.to, f.format);
    target.setHeader(
      'Content-Type',
      f.format === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    target.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    target.setHeader('Cache-Control', 'no-store');

    // No head = no audit rows yet: seq ≤ 0 matches nothing, so the file has only the header.
    const batches = this.exportBatches(base, head?.seq ?? 0n, localTime);
    try {
      if (f.format === 'csv') await this.writeCsv(batches, target);
      else await this.writeXlsx(batches, target);
    } catch (err) {
      // Headers are already sent: the error filter can't answer any more. Cut the connection so
      // the client sees a failed download rather than a silently truncated file.
      this.logger.error(`Audit export failed mid-stream: ${(err as Error).message}`);
      target.destroy(err as Error);
    }
  }

  /** Reads the frozen row set in seq order, one batch at a time. */
  private async *exportBatches(
    base: Prisma.AuditLogWhereInput,
    headSeq: bigint,
    localTime: (at: Date) => string,
  ): AsyncGenerator<AuditExportRecord[]> {
    let after: bigint | null = null;
    for (;;) {
      const rows: Row[] = await this.db.client.auditLog.findMany({
        where: { ...base, seq: { ...(after !== null ? { gt: after } : {}), lte: headSeq } },
        orderBy: { seq: 'asc' },
        take: EXPORT_BATCH,
      });
      if (rows.length === 0) return;
      yield rows.map((r) => toAuditExportRecord(r, localTime));
      const last = rows.at(-1);
      if (!last || rows.length < EXPORT_BATCH) return;
      after = last.seq;
    }
  }

  /** CSV with a UTF-8 BOM, honouring back-pressure so a slow client doesn't buffer the file. */
  private async writeCsv(
    batches: AsyncIterable<AuditExportRecord[]>,
    target: Response,
  ): Promise<void> {
    const write = async (chunk: string) => {
      if (!target.write(chunk)) await once(target, 'drain');
    };
    await write(CSV_BOM + csvLine(AUDIT_EXPORT_COLUMNS.map((c) => c.header)));
    for await (const records of batches) {
      await write(records.map((r) => csvLine(AUDIT_EXPORT_COLUMNS.map((c) => r[c.key]))).join(''));
    }
    target.end();
  }

  /** xlsx through ExcelJS's streaming writer (rows are committed and flushed as they go). */
  private async writeXlsx(
    batches: AsyncIterable<AuditExportRecord[]>,
    target: Response,
  ): Promise<void> {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: target,
      useStyles: true,
      useSharedStrings: false,
    });
    workbook.creator = 'Vedra Visit';
    const sheet = workbook.addWorksheet('Audit trail', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = AUDIT_EXPORT_COLUMNS.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width,
    }));
    const header = sheet.getRow(1);
    header.font = { bold: true };
    header.commit();
    for await (const records of batches) {
      for (const r of records) {
        // seq as a number so the auditor can sort/filter numerically; every other cell is text
        // (ExcelJS writes strings as strings, so nothing is ever evaluated as a formula).
        sheet.addRow({ ...r, seq: Number(r.seq) }).commit();
      }
    }
    sheet.commit();
    await workbook.commit();
  }

  /**
   * The WHERE clause shared by the viewer and the export.
   *
   * @param f  - Filters (from/to are local dates of the site).
   * @param tz - Site timezone.
   * @returns The Prisma filter (the tenant is added by the scoped client).
   */
  private filterWhere(f: FilterInput, tz: string): Prisma.AuditLogWhereInput {
    const q = f.q?.trim();
    return {
      ...(f.category ? { category: f.category } : {}),
      ...(f.action ? { action: f.action } : {}),
      // Uses the (tenant_id, actor_user_id, at) index.
      ...(f.actorId ? { actorUserId: f.actorId } : {}),
      ...(f.from || f.to
        ? {
            at: {
              ...(f.from ? { gte: startOfLocalDay(f.from, tz) } : {}),
              ...(f.to ? { lt: startOfLocalDay(addDays(f.to, 1), tz) } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { entityLabel: { contains: q, mode: 'insensitive' as const } },
              { actorName: { contains: q, mode: 'insensitive' as const } },
              { entityId: q },
              { action: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
  }

  /** Maps rows to the contract, resolving gate names in one query. */
  private async toItems(rows: Row[]): Promise<AuditLogItem[]> {
    const gateIds = [...new Set(rows.map((r) => r.gateId).filter((g): g is string => !!g))];
    const gates = gateIds.length
      ? await this.db.client.gate.findMany({
          where: { id: { in: gateIds } },
          select: { id: true, name: true },
        })
      : [];
    const gateName = new Map(gates.map((g) => [g.id, g.name]));
    return rows.map((r) => ({
      id: r.id.toString(),
      seq: r.seq.toString(),
      at: r.at.toISOString(),
      actorType: r.actorType,
      actorName: r.actorName,
      actorRole: r.actorRole,
      category: r.category,
      action: r.action,
      entity: r.entity,
      entityId: r.entityId,
      entityLabel: r.entityLabel,
      outcome: r.outcome,
      reason: r.reason,
      ip: r.ip,
      gateName: r.gateId ? (gateName.get(r.gateId) ?? null) : null,
      changes: r.changes ?? null,
    }));
  }

  /** @returns The caller's first site's timezone (date filters are local dates). */
  private async timezone(): Promise<string> {
    const siteId =
      RequestContext.get().siteId ?? RequestContext.get().principal?.siteIds[0] ?? null;
    const site = await this.db.client.site.findFirst({
      where: siteId ? { id: siteId } : {},
      select: { timezone: true },
    });
    return site?.timezone ?? DEFAULT_TIMEZONE;
  }
}
