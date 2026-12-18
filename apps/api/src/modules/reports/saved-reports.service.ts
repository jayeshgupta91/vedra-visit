/**
 * @file saved-reports.service.ts
 * @module reports
 *
 * Saved report definitions for the Reports screen (ROADMAP Step 6, SYSTEM_DESIGN §5.4,
 * ADR-034; contract packages/shared/src/contracts/jobs.ts).
 *
 * Visibility: the caller's own reports, reports other users shared (`is_shared`) and
 * tenant-wide reports (`owner_user_id` NULL). Who may change one: its owner; a tenant-wide one
 * only a user with config.manage (who is also the only one who may make a report tenant-wide).
 * Every write audits ADMIN.SAVED_REPORT_* in its transaction. A definition holds filters and
 * column names, not visitor data; the free-text filter `q` is kept out of audit `changes`
 * because a user may have typed a visitor's name into it.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  JobErrorCode,
  type SavedReport,
  type SavedReportDefinition,
  SavedReportDefinitionSchema,
  type SavedReportUpsertSchema,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';

/** Parsed body (defaults applied). */
export type SavedReportBody = z.output<typeof SavedReportUpsertSchema>;

type Row = Prisma.SavedReportGetPayload<{ include: { owner: { select: { name: true } } } }>;

function notFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, JobErrorCode.SAVED_REPORT_NOT_FOUND, 'This saved report no longer exists.');
}

function nameTaken(): AppException {
  return new AppException(HttpStatus.CONFLICT, JobErrorCode.SAVED_REPORT_NAME_TAKEN, 'You already have a report with this name.');
}

/** Audit view: no free-text search term. */
function auditView(r: { name: string; definition: unknown; isShared: boolean; tenantWide: boolean }): Record<string, unknown> {
  const def = r.definition as Partial<SavedReportDefinition> | null;
  return {
    name: r.name,
    report: def?.report ?? null,
    columns: (def?.columns ?? []).length,
    isShared: r.isShared,
    tenantWide: r.tenantWide,
  };
}

/** Saved report CRUD. */
@Injectable()
export class SavedReportsService {
  /**
   * @param db    - Tenant-scoped client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  private me(): { userId: string; isAdmin: boolean } {
    const p = requirePrincipal();
    return { userId: p.userId, isAdmin: p.permissions.has('config.manage') };
  }

  private toReport(row: Row, me: { userId: string; isAdmin: boolean }): SavedReport {
    const parsed = SavedReportDefinitionSchema.safeParse(row.definition);
    const tenantWide = row.ownerUserId === null;
    return {
      id: row.id,
      name: row.name,
      definition: parsed.success ? parsed.data : (row.definition as unknown as SavedReportDefinition),
      isShared: row.isShared,
      tenantWide,
      canEdit: tenantWide ? me.isAdmin : row.ownerUserId === me.userId,
      ownerName: row.owner?.name ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Reports the caller may see. */
  private visibleWhere(userId: string): Prisma.SavedReportWhereInput {
    return { OR: [{ ownerUserId: userId }, { isShared: true }, { ownerUserId: null }] };
  }

  /** @returns Own, shared and tenant-wide reports, by name. */
  async list(): Promise<SavedReport[]> {
    const me = this.me();
    const rows = await this.db.client.savedReport.findMany({
      where: this.visibleWhere(me.userId),
      include: { owner: { select: { name: true } } },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    });
    return rows.map((r) => this.toReport(r, me));
  }

  /** 409 when the same owner (or the tenant-wide set) already has this name. */
  private async checkName(tx: Pick<TenantTx, 'savedReport'>, ownerUserId: string | null, name: string, exceptId: string | null): Promise<void> {
    const clash = await tx.savedReport.findFirst({
      where: { ownerUserId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw nameTaken();
  }

  /**
   * @param body - Name, definition, sharing.
   * @returns The new report.
   * @throws 403 FORBIDDEN (tenant-wide without config.manage); 409 SAVED_REPORT_NAME_TAKEN.
   * @sideeffect Audit ADMIN.SAVED_REPORT_CREATED.
   */
  async create(body: SavedReportBody): Promise<SavedReport> {
    const me = this.me();
    if (body.tenantWide && !me.isAdmin) {
      throw new AppException(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN, 'Only a configuration admin can save a report for everyone.');
    }
    const ownerUserId = body.tenantWide ? null : me.userId;
    const id = uuidv7();
    await this.db.client.$transaction(async (tx) => {
      await this.checkName(tx, ownerUserId, body.name, null);
      await tx.savedReport.create({
        data: {
          id,
          tenantId: requirePrincipal().tenantId,
          ownerUserId,
          name: body.name,
          definition: body.definition as unknown as Prisma.InputJsonValue,
          isShared: body.tenantWide ? true : body.isShared,
        },
      });
      await this.audit.record(tx, {
        action: 'ADMIN.SAVED_REPORT_CREATED',
        entity: 'SavedReport',
        entityId: id,
        entityLabel: `Saved report ${body.name}`,
        changes: diff(null, auditView(body)),
      });
    });
    return this.get(id);
  }

  private async get(id: string): Promise<SavedReport> {
    const me = this.me();
    const row = await this.db.client.savedReport.findFirst({
      where: { id, ...this.visibleWhere(me.userId) },
      include: { owner: { select: { name: true } } },
    });
    if (!row) throw notFound();
    return this.toReport(row, me);
  }

  /** Loads a visible report and checks the caller may change it. */
  private async loadEditable(tx: Pick<TenantTx, 'savedReport'>, id: string, me: { userId: string; isAdmin: boolean }) {
    const row = await tx.savedReport.findFirst({ where: { id, ...this.visibleWhere(me.userId) } });
    if (!row) throw notFound();
    const may = row.ownerUserId === null ? me.isAdmin : row.ownerUserId === me.userId;
    if (!may) {
      throw new AppException(HttpStatus.FORBIDDEN, JobErrorCode.SAVED_REPORT_NOT_OWNER, 'Only the owner can change this report.');
    }
    return row;
  }

  /**
   * @param id   - Report id.
   * @param body - New name, definition, sharing.
   * @returns The report.
   * @throws 404; 403 SAVED_REPORT_NOT_OWNER / FORBIDDEN; 409 SAVED_REPORT_NAME_TAKEN.
   * @sideeffect Audit ADMIN.SAVED_REPORT_UPDATED (no record when nothing changed).
   */
  async update(id: string, body: SavedReportBody): Promise<SavedReport> {
    const me = this.me();
    if (body.tenantWide && !me.isAdmin) {
      throw new AppException(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN, 'Only a configuration admin can save a report for everyone.');
    }
    await this.db.client.$transaction(async (tx) => {
      const row = await this.loadEditable(tx, id, me);
      // Turning a tenant-wide report into a personal one makes the admin who did it the owner.
      const ownerUserId = body.tenantWide ? null : (row.ownerUserId ?? me.userId);
      await this.checkName(tx, ownerUserId, body.name, id);
      const before = auditView({ ...row, tenantWide: row.ownerUserId === null });
      const after = auditView(body);
      const changes = diff(before, after);
      const definitionChanged = JSON.stringify(row.definition) !== JSON.stringify(body.definition);
      if (changes.length === 0 && !definitionChanged) return;
      await tx.savedReport.update({
        where: { id },
        data: {
          ownerUserId,
          name: body.name,
          definition: body.definition as unknown as Prisma.InputJsonValue,
          isShared: body.tenantWide ? true : body.isShared,
        },
      });
      await this.audit.record(tx, {
        action: 'ADMIN.SAVED_REPORT_UPDATED',
        entity: 'SavedReport',
        entityId: id,
        entityLabel: `Saved report ${body.name}`,
        changes,
        meta: { definitionChanged },
      });
    });
    return this.get(id);
  }

  /**
   * @param id - Report id.
   * @throws 404; 403 SAVED_REPORT_NOT_OWNER.
   * @sideeffect Audit ADMIN.SAVED_REPORT_DELETED.
   */
  async remove(id: string): Promise<void> {
    const me = this.me();
    await this.db.client.$transaction(async (tx) => {
      const row = await this.loadEditable(tx, id, me);
      await tx.savedReport.delete({ where: { id } });
      await this.audit.record(tx, {
        action: 'ADMIN.SAVED_REPORT_DELETED',
        entity: 'SavedReport',
        entityId: id,
        entityLabel: `Saved report ${row.name}`,
        changes: diff(auditView({ ...row, tenantWide: row.ownerUserId === null }), null),
      });
    });
  }
}
