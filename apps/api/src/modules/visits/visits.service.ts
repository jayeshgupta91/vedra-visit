/**
 * @file visits.service.ts
 * @module visits
 *
 * Business logic for the visit lifecycle (DEMO_PLAN §3, SYSTEM_DESIGN §6–7): check-in, the
 * host approval hand-off, guard override, check-out, the gate lists and the visit detail.
 *
 * Rules enforced here:
 *   - Every status change goes through {@link VisitsService.transition} (or, for a new visit,
 *     `assertTransition(null, …)`), which applies the state machine of visit-state.ts with an
 *     optimistic `WHERE status = <from>` and writes the audit records in the SAME transaction.
 *   - `customData` is validated against the visitor type's published form with the shared
 *     `buildCustomDataSchema`; a stale form version is refused (409 FORM_OUTDATED).
 *   - Sensitive `id_number` answers are stored only masked (last 4) + HMAC (db-engineer D1).
 *   - Watchlist: BLOCK → the visit is stored as BLOCKED, audited, and 409 WATCHLIST_BLOCKED is
 *     returned; ALERT → check-in proceeds and `WATCHLIST.MATCHED` is audited.
 *   - Badge number `<SITE>-<YYMMDD>-<NNNN>` from `counters` (atomic upsert … RETURNING, site
 *     timezone date) and a random QR token are assigned only when the visitor is admitted.
 *   - Every query is tenant-scoped (TenantPrismaService) and site-scoped for guard routes.
 *   - A supervisor edit (`PATCH /visits/:id`, ADR-026) is planned by visit-edit.ts and applied
 *     with the same optimistic `WHERE status = <read status>` and `VISIT.EDITED` in one tx.
 *
 * Demo-track simplifications (DEMO_PLAN §5): single-step approval by the host; no SSE (clients
 * poll); flags such as approval/photo/max duration are visitor-type columns, not config keys.
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type Checkout,
  type CreateVisit,
  type EditVisit,
  type FormDefinition,
  OrgAdminErrorCode,
  type VisitDetail,
  VisitStatus,
  type VisitSummary,
  buildCustomDataSchema,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal, siteWhere, visibleSiteIds } from '../../common/context/site-scope.js';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import type { TenantScopedClient } from '../../common/prisma/tenant-scope.js';
import { hashIdNumber, maskIdNumber, maskMobile, newQrToken } from '../../common/privacy/pii.js';
import { DEFAULT_TIMEZONE, addDays, localDate, startOfLocalDay } from '../../common/time/zoned.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditEvent } from '../audit/audit.types.js';
import { type ResolvedIdentifier, VisitorsService } from '../visitors/visitors.service.js';
import { planVisitEdit, visitNotEditable } from './visit-edit.js';
import { InvalidTransitionError, assertTransition, isOverstay } from './visit-state.js';

/** The interactive-transaction client of the tenant-scoped Prisma client. */
type Tx = Parameters<Parameters<TenantScopedClient['$transaction']>[0]>[0];

/** Relations needed to build a `VisitSummary`. */
const SUMMARY_INCLUDE = {
  visitor: { select: { id: true, fullName: true, mobile: true, photoFileId: true } },
  visitorType: { select: { id: true, code: true, name: true, color: true } },
  host: { select: { id: true, name: true, department: true } },
  checkInGate: { select: { id: true, name: true } },
  checkOutGate: { select: { id: true, name: true } },
} as const;

type SummaryRow = Prisma.VisitGetPayload<{ include: typeof SUMMARY_INCLUDE }>;

/** Max rows of `GET /visits` (contract). */
const SEARCH_LIMIT = 200;
/** Max rows of the inside/pending lists (a large site's evacuation list still fits). */
const LIST_LIMIT = 1000;

/** The site a visit belongs to, with what badge numbering needs. */
interface SiteInfo {
  id: string;
  code: string;
  timezone: string;
}

/**
 * The audit label of a visit: its badge number, never the visitor's name (§11.4).
 *
 * @param badgeNo - Badge number, if assigned.
 * @returns e.g. `Visit HQ-261217-0042` or `Visit (no badge)`.
 */
export function visitAuditLabel(badgeNo: string | null): string {
  return badgeNo ? `Visit ${badgeNo}` : 'Visit (no badge)';
}

function visitNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    'VISIT_NOT_FOUND',
    'Visit not found. Check the badge or search again.',
  );
}

function invalidState(
  message = 'This visit has already moved on. Refresh and try again.',
): AppException {
  return new AppException(HttpStatus.CONFLICT, 'INVALID_STATE', message);
}

/**
 * Maps a visit row to the `VisitSummary` contract.
 *
 * @param row       - Visit with summary relations.
 * @param includeQr - Only `visit.checkin` users receive the QR token (they print the badge).
 * @param now       - For the overstay flag.
 * @returns The contract shape (mobile masked).
 */
export function toVisitSummary(
  row: SummaryRow,
  includeQr: boolean,
  now = new Date(),
): VisitSummary {
  return {
    id: row.id,
    status: row.status as VisitStatus,
    badgeNo: row.badgeNo,
    qrToken: includeQr ? row.qrToken : null,
    visitor: {
      id: row.visitor.id,
      fullName: row.visitor.fullName,
      mobileMasked: maskMobile(row.visitor.mobile) ?? '',
      photoFileId: row.photoFileId ?? row.visitor.photoFileId,
    },
    visitorType: row.visitorType,
    // Explicit fields: a caller may load more host columns (e.g. phone) than the summary shows.
    host: { id: row.host.id, name: row.host.name, department: row.host.department },
    purpose: row.purpose,
    gateIn: row.checkInGate,
    gateOut: row.checkOutGate,
    createdAt: row.createdAt.toISOString(),
    checkInAt: row.checkInAt?.toISOString() ?? null,
    checkOutAt: row.checkOutAt?.toISOString() ?? null,
    expectedOutAt: row.expectedOutAt?.toISOString() ?? null,
    overstay: isOverstay(row, now),
    approvalRequestedAt: row.approvalRequestedAt?.toISOString() ?? null,
  };
}

/** Visit lifecycle, lists and detail. */
@Injectable()
export class VisitsService {
  /**
   * @param db       - Tenant-scoped Prisma client.
   * @param audit    - Audit writer.
   * @param visitors - Watchlist matching.
   * @param env      - ID_HASH_KEY.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly visitors: VisitorsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /* ---------------------------------------------------------------------------- check-in -- */

  /**
   * Checks a visitor in (`POST /visits`).
   *
   * @param body - Validated request.
   * @returns The visit: CHECKED_IN (badge + QR) or PENDING_APPROVAL.
   * @throws AppException 404 VISITOR_TYPE_NOT_FOUND / HOST_NOT_FOUND, 409 FORM_OUTDATED,
   *         400 VALIDATION_FAILED (customData) / PHOTO_REQUIRED / PHOTO_NOT_FOUND,
   *         409 WATCHLIST_BLOCKED (the BLOCKED visit is stored and audited first).
   * @sideeffect Upserts the visitor; audit `VISIT.CHECKED_IN` or `VISIT.APPROVAL_REQUESTED`
   *             (+ `WATCHLIST.MATCHED` on an ALERT); creates the host's approval row.
   */
  async create(body: CreateVisit): Promise<VisitSummary> {
    const tenantId = RequestContext.requireTenantId();
    const ctx = RequestContext.get();
    const principal = requirePrincipal();
    const site = await this.resolveSite();

    const type = await this.db.client.visitorType.findFirst({
      where: { id: body.visitorTypeId, isActive: true },
      include: { publishedFormVersion: true },
    });
    const form = type?.publishedFormVersion;
    if (!type || !form) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'VISITOR_TYPE_NOT_FOUND',
        'This visitor type is no longer available.',
      );
    }
    if (form.id !== body.formVersionId) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'FORM_OUTDATED',
        'The form for this visitor type was just changed. Reload the form and submit again.',
        { formVersionId: form.id, version: form.version },
      );
    }
    const definition = form.definition as unknown as FormDefinition;
    const { customData, profileData, idNumberMasked, idNumberHash } = this.prepareCustomData(
      definition,
      body.customData,
    );

    const host = await this.db.client.employee.findFirst({
      where: { id: body.hostEmployeeId, isActive: true },
      select: { id: true },
    });
    if (!host) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'HOST_NOT_FOUND',
        'The selected host is not available. Choose another host.',
      );
    }

    // The configured identifier (ADR-024): the mobile by default, else `body.identifier`.
    const identifier = await this.visitors.resolveForCheckIn(body.mobile, body.identifier);
    const existing = await this.db.client.visitor.findFirst({
      where: { identifierType: identifier.type, identifierValue: identifier.value },
      select: { id: true, photoFileId: true },
    });
    if (body.photoFileId) {
      const file = await this.db.client.storedFile.findFirst({
        where: { id: body.photoFileId, purgedAt: null },
        select: { id: true },
      });
      if (!file) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'PHOTO_NOT_FOUND',
          'The photo was not found. Take the photo again.',
        );
      }
    }
    // A repeat visitor's last photo is reused when no new one is taken.
    const photoFileId = body.photoFileId ?? existing?.photoFileId ?? null;
    if (type.photoRequired && !photoFileId) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'PHOTO_REQUIRED',
        'A photo is required for this visitor type.',
      );
    }

    // The contact mobile is always checked, plus every ID hash we have (form field, identifier).
    const hit = await this.visitors.watchlistMatch(
      body.mobile,
      idNumberHash,
      identifier.idNumberHash,
    );
    const now = new Date();
    const base = {
      id: uuidv7(),
      tenantId,
      siteId: site.id,
      visitorTypeId: type.id,
      formVersionId: form.id,
      hostEmployeeId: host.id,
      purpose: body.purpose,
      customData: customData as Prisma.InputJsonValue,
      photoFileId,
      // An ID_NUMBER identifier counts as the visit's ID when the form captured none.
      idNumberMasked: idNumberMasked ?? (identifier.idNumberHash ? identifier.display : null),
      idNumberHash: idNumberHash ?? identifier.idNumberHash,
      consentTextHash: form.consentTextHash,
      consentAt: now,
      // Recorded even while pending: it is where the visitor is waiting, and where the badge
      // will be handed over once the host approves.
      checkInGateId: ctx.gateId,
      checkInBy: principal.userId,
    };
    const visitorArgs = {
      identifier,
      mobile: body.mobile,
      fullName: body.fullName,
      photoFileId,
      typeId: type.id,
      typeCode: type.code,
      hostId: host.id,
      profileData,
      now,
    };

    if (hit?.action === 'BLOCK') {
      assertTransition(null, VisitStatus.BLOCKED);
      await this.db.client.$transaction(async (tx) => {
        const visitor = await this.upsertVisitor(tx, { ...visitorArgs, countVisit: false });
        await tx.visit.create({
          data: { ...base, visitorId: visitor.id, status: VisitStatus.BLOCKED },
        });
        await this.audit.record(tx, {
          action: 'WATCHLIST.MATCHED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: { action: 'BLOCK', watchlistEntryId: hit.id },
        });
        await this.audit.record(tx, {
          action: 'VISIT.BLOCKED',
          outcome: 'DENIED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: { visitorType: type.code, watchlistEntryId: hit.id },
        });
      });
      throw new AppException(
        HttpStatus.CONFLICT,
        'WATCHLIST_BLOCKED',
        'Entry refused: this visitor is on the watchlist. Contact the security supervisor.',
        { visitId: base.id },
      );
    }

    const status = type.requiresApproval ? VisitStatus.PENDING_APPROVAL : VisitStatus.CHECKED_IN;
    assertTransition(null, status);
    await this.db.client.$transaction(async (tx) => {
      const visitor = await this.upsertVisitor(tx, { ...visitorArgs, countVisit: true });
      if (status === VisitStatus.CHECKED_IN) {
        const admission = await this.admissionData(tx, site, type.maxDurationMinutes, now);
        await tx.visit.create({ data: { ...base, ...admission, visitorId: visitor.id, status } });
        await this.audit.record(tx, {
          action: 'VISIT.CHECKED_IN',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(admission.badgeNo),
          meta: {
            via: 'DIRECT',
            visitorType: type.code,
            formVersion: form.version,
            badgeNo: admission.badgeNo,
          },
        });
      } else {
        await tx.visit.create({
          data: { ...base, visitorId: visitor.id, status, approvalRequestedAt: now },
        });
        await tx.approval.create({
          data: { id: uuidv7(), tenantId, visitId: base.id, approverEmployeeId: host.id },
        });
        await this.audit.record(tx, {
          action: 'VISIT.APPROVAL_REQUESTED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: { visitorType: type.code, formVersion: form.version, hostEmployeeId: host.id },
        });
      }
      if (hit?.action === 'ALERT') {
        await this.audit.record(tx, {
          action: 'WATCHLIST.MATCHED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: { action: 'ALERT', watchlistEntryId: hit.id },
        });
      }
    });
    return this.summary(base.id);
  }

  /**
   * Validates the answers and applies the privacy rules for sensitive fields.
   *
   * @returns What to store on the visit, what to keep in the visitor profile (no sensitive
   *          fields), and the masked/hashed ID number (first `id_number` field).
   * @throws ValidationFailedException with `customData.<key>` paths.
   */
  private prepareCustomData(
    definition: FormDefinition,
    raw: Record<string, unknown>,
  ): {
    customData: Record<string, unknown>;
    profileData: Record<string, unknown>;
    idNumberMasked: string | null;
    idNumberHash: string | null;
  } {
    const parsed = buildCustomDataSchema(definition).safeParse(raw);
    if (!parsed.success) {
      throw new ValidationFailedException(
        toValidationIssues(parsed.error.issues).map((i) => ({
          ...i,
          path: i.path ? `customData.${i.path}` : 'customData',
        })),
      );
    }
    const values = parsed.data as Record<string, unknown>;
    const customData: Record<string, unknown> = {};
    const profileData: Record<string, unknown> = {};
    let idNumberMasked: string | null = null;
    let idNumberHash: string | null = null;
    for (const field of definition.fields) {
      const value = values[field.key];
      // Optional fields arrive as '' or null from the form: store nothing for them.
      if (value === undefined || value === null || value === '') continue;
      if (field.sensitive === 'id_number' && typeof value === 'string') {
        const masked = maskIdNumber(value);
        customData[field.key] = masked;
        if (!idNumberHash) {
          idNumberMasked = masked;
          idNumberHash = hashIdNumber(this.env.ID_HASH_KEY, value);
        }
        continue;
      }
      customData[field.key] = value;
      profileData[field.key] = value;
    }
    return { customData, profileData, idNumberMasked, idNumberHash };
  }

  /**
   * Creates or refreshes the visitor row (repeat-visitor auto-fill), matched on the configured
   * identifier; a changed contact mobile is updated on the existing visitor.
   *
   * @param countVisit - false for a BLOCKED attempt: no visit count, profile or last-host update.
   * @returns The visitor id.
   */
  private async upsertVisitor(
    tx: Tx,
    args: {
      identifier: ResolvedIdentifier;
      mobile: string;
      fullName: string;
      photoFileId: string | null;
      typeId: string;
      typeCode: string;
      hostId: string;
      profileData: Record<string, unknown>;
      now: Date;
      countVisit: boolean;
    },
  ): Promise<{ id: string }> {
    const tenantId = RequestContext.requireTenantId();
    const existing = await tx.visitor.findFirst({
      where: {
        identifierType: args.identifier.type,
        identifierValue: args.identifier.value,
      },
      select: { id: true, profile: true },
    });
    const visitUpdate = args.countVisit
      ? {
          lastVisitAt: args.now,
          lastVisitorTypeId: args.typeId,
          lastHostEmployeeId: args.hostId,
        }
      : {};
    if (existing) {
      const profile = { ...((existing.profile ?? {}) as Record<string, unknown>) };
      if (args.countVisit) profile[args.typeCode] = args.profileData;
      await tx.visitor.update({
        where: { id: existing.id },
        data: {
          fullName: args.fullName,
          mobile: args.mobile,
          identifierDisplay: args.identifier.display,
          ...(args.photoFileId ? { photoFileId: args.photoFileId } : {}),
          ...visitUpdate,
          ...(args.countVisit
            ? { visitCount: { increment: 1 }, profile: profile as Prisma.InputJsonValue }
            : {}),
        },
      });
      return { id: existing.id };
    }
    const id = uuidv7();
    await tx.visitor.create({
      data: {
        id,
        tenantId,
        mobile: args.mobile,
        identifierType: args.identifier.type,
        identifierValue: args.identifier.value,
        identifierDisplay: args.identifier.display,
        fullName: args.fullName,
        photoFileId: args.photoFileId,
        visitCount: args.countVisit ? 1 : 0,
        profile: (args.countVisit
          ? { [args.typeCode]: args.profileData }
          : {}) as Prisma.InputJsonValue,
        ...visitUpdate,
      },
    });
    return { id };
  }

  /**
   * The columns set when a visitor is admitted: badge number, QR token, times.
   *
   * @param site               - Visit site (code + timezone for the badge number).
   * @param maxDurationMinutes - Visitor type limit (expected check-out).
   * @param now                - Check-in time.
   * @returns Column values for the visit.
   */
  private async admissionData(
    tx: Tx,
    site: SiteInfo,
    maxDurationMinutes: number,
    now: Date,
  ): Promise<{ badgeNo: string; qrToken: string; checkInAt: Date; expectedOutAt: Date }> {
    const badgeNo = await this.nextBadgeNo(tx, site, now);
    return {
      badgeNo,
      qrToken: newQrToken(),
      checkInAt: now,
      expectedOutAt: new Date(now.getTime() + maxDurationMinutes * 60_000),
    };
  }

  /**
   * Allocates the next badge number of the site's local day.
   * INSERT … ON CONFLICT DO UPDATE … RETURNING takes a row lock, so two gates admitting at the
   * same second still get distinct, gap-free numbers; a rolled-back check-in rolls the counter
   * back too. Raw SQL is not tenant-scoped, so tenant_id is set explicitly.
   *
   * @returns e.g. `HQ-261218-0007`.
   */
  private async nextBadgeNo(tx: Tx, site: SiteInfo, now: Date): Promise<string> {
    const tenantId = RequestContext.requireTenantId();
    const day = localDate(now, site.timezone);
    const rows = await tx.$queryRaw<Array<{ last_seq: number }>>(Prisma.sql`
      INSERT INTO counters (tenant_id, site_id, date, last_seq)
      VALUES (${tenantId}::uuid, ${site.id}::uuid, ${day}::date, 1)
      ON CONFLICT (site_id, date) DO UPDATE SET last_seq = counters.last_seq + 1
      RETURNING last_seq`);
    const seq = Number(rows[0]?.last_seq ?? 0);
    if (!seq) throw new Error('Badge counter returned no value');
    const yymmdd = day.slice(2).replace(/-/g, '');
    return `${site.code}-${yymmdd}-${String(seq).padStart(4, '0')}`;
  }

  /* --------------------------------------------------------------------------- transition -- */

  /**
   * THE place where an existing visit changes status (SYSTEM_DESIGN §7.1). Checks the state
   * machine, applies the update only if the status is still `from` (optimistic lock against a
   * second gate or a double tap), and writes the audit records in the same transaction.
   *
   * @param tx     - The caller's transaction.
   * @param visit  - Id and the status the caller read.
   * @param to     - Target status.
   * @param data   - Other columns to set.
   * @param events - Audit records to write (at least one).
   * @throws AppException 409 INVALID_STATE for a forbidden or concurrent move.
   */
  async transition(
    tx: Tx,
    visit: { id: string; status: string },
    to: VisitStatus,
    data: Prisma.VisitUncheckedUpdateManyInput,
    events: [AuditEvent, ...AuditEvent[]],
  ): Promise<void> {
    try {
      assertTransition(visit.status as VisitStatus, to);
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        throw invalidState(
          to === VisitStatus.CHECKED_OUT
            ? 'This visitor is not checked in.'
            : 'This visit has already been decided.',
        );
      }
      throw err;
    }
    const { count } = await tx.visit.updateMany({
      where: { id: visit.id, status: visit.status },
      data: { ...data, status: to },
    });
    if (count !== 1) throw invalidState();
    for (const event of events) await this.audit.record(tx, event);
  }

  /* ---------------------------------------------------------------------------- check-out -- */

  /**
   * Checks a visitor out by badge QR or visit id. The QR token is cleared, so a badge can't be
   * used twice (a second scan answers 404).
   *
   * @param body - `{ qrToken }` or `{ visitId }`.
   * @returns The checked-out visit.
   * @throws AppException 404 VISIT_NOT_FOUND, 409 INVALID_STATE.
   * @sideeffect Audit `VISIT.CHECKED_OUT` (method QR/MANUAL, duration).
   */
  async checkout(body: Checkout): Promise<VisitSummary> {
    const ctx = RequestContext.get();
    const principal = requirePrincipal();
    const byQr = 'qrToken' in body;
    const visit = await this.db.client.visit.findFirst({
      where: { ...(byQr ? { qrToken: body.qrToken } : { id: body.visitId }), ...siteWhere() },
      select: { id: true, status: true, badgeNo: true, checkInAt: true },
    });
    if (!visit) throw visitNotFound();
    const now = new Date();
    await this.db.client.$transaction((tx) =>
      this.transition(
        tx,
        visit,
        VisitStatus.CHECKED_OUT,
        {
          checkOutAt: now,
          checkOutGateId: ctx.gateId,
          checkOutBy: principal.userId,
          qrToken: null,
        },
        [
          {
            action: 'VISIT.CHECKED_OUT',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: visitAuditLabel(visit.badgeNo),
            meta: {
              method: byQr ? 'QR' : 'MANUAL',
              durationMinutes: visit.checkInAt
                ? Math.round((now.getTime() - visit.checkInAt.getTime()) / 60_000)
                : null,
            },
          },
        ],
      ),
    );
    return this.summary(visit.id);
  }

  /* --------------------------------------------------------------------------------- edit -- */

  /**
   * `PATCH /visits/:id` (`visit.edit`): corrects the purpose or answers, or extends/shortens a
   * stay, with a mandatory reason (validated by the controller). Rules in visit-edit.ts.
   *
   * @param id   - Visit id.
   * @param body - Validated edit (only what changes + reason).
   * @returns The visit detail after the edit (no extra `VISIT_VIEWED` record: the edit's own
   *          audit row already says who looked at and changed it).
   * @throws AppException 404 VISIT_NOT_FOUND (also outside the user's sites), 409 INVALID_STATE,
   *         400 INVALID_EXPECTED_OUT / VALIDATION_FAILED.
   * @sideeffect Audit `VISIT.EDITED` (entity Visit, so it shows on the visit timeline) with the
   *             reason; nothing is written when nothing changed.
   */
  async edit(id: string, body: EditVisit): Promise<VisitDetail> {
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      include: { formVersion: { select: { definition: true, version: true } } },
    });
    if (!visit) throw visitNotFound();
    const plan = planVisitEdit(
      {
        status: visit.status,
        purpose: visit.purpose,
        customData: (visit.customData ?? {}) as Record<string, unknown>,
        checkInAt: visit.checkInAt,
        expectedOutAt: visit.expectedOutAt,
      },
      body,
      visit.formVersion.definition as unknown as FormDefinition,
      (raw) => hashIdNumber(this.env.ID_HASH_KEY, raw),
    );
    // TODO(step-4): when the edit sets a new ID hash, re-run the watchlist check and alert the
    // supervisor on a BLOCK match (ADR-026); today only check-in and lookup match.
    if (plan.changes.length > 0) {
      const { customData, ...columns } = plan.data;
      await this.db.client.$transaction(async (tx) => {
        // Optimistic lock: a check-out or decision between our read and this write wins, and
        // the edit is refused instead of silently editing a closed visit.
        const { count } = await tx.visit.updateMany({
          where: { id: visit.id, status: visit.status },
          data: {
            ...columns,
            ...(customData ? { customData: customData as Prisma.InputJsonValue } : {}),
          },
        });
        if (count !== 1)
          throw visitNotEditable('This visit has just changed. Refresh and try again.');
        await this.audit.record(tx, {
          action: 'VISIT.EDITED',
          entity: 'Visit',
          entityId: visit.id,
          entityLabel: visitAuditLabel(visit.badgeNo),
          changes: plan.changes,
          reason: body.reason,
          meta: { status: visit.status, formVersion: visit.formVersion.version },
        });
      });
    }
    return this.loadDetail(visit.id);
  }

  /* -------------------------------------------------------------------- override/approval -- */

  /**
   * Admits a PENDING_APPROVAL visit without the host's answer (`visit.override`).
   *
   * @param id     - Visit id.
   * @param reason - Mandatory reason (≥ 5 chars, validated by the controller).
   * @returns The checked-in visit (badge + QR).
   * @throws AppException 404 VISIT_NOT_FOUND, 409 INVALID_STATE.
   * @sideeffect Audit `VISIT.OVERRIDDEN` (with the reason) and `VISIT.CHECKED_IN` (via OVERRIDE).
   */
  async override(id: string, reason: string): Promise<VisitSummary> {
    const ctx = RequestContext.get();
    const principal = requirePrincipal();
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      include: { visitorType: { select: { maxDurationMinutes: true } }, site: true },
    });
    if (!visit) throw visitNotFound();
    if (visit.status !== VisitStatus.PENDING_APPROVAL)
      throw invalidState('Only a visit waiting for approval can be admitted this way.');
    const now = new Date();
    await this.db.client.$transaction(async (tx) => {
      const admission = await this.admissionData(
        tx,
        visit.site,
        visit.visitorType.maxDurationMinutes,
        now,
      );
      const label = visitAuditLabel(admission.badgeNo);
      await this.transition(
        tx,
        visit,
        VisitStatus.CHECKED_IN,
        {
          ...admission,
          overrideBy: principal.userId,
          overrideReason: reason,
          checkInBy: principal.userId,
          ...(ctx.gateId ? { checkInGateId: ctx.gateId } : {}),
        },
        [
          {
            action: 'VISIT.OVERRIDDEN',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: label,
            reason,
          },
          {
            action: 'VISIT.CHECKED_IN',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: label,
            meta: { via: 'OVERRIDE', badgeNo: admission.badgeNo },
          },
        ],
      );
    });
    return this.summary(visit.id);
  }

  /**
   * The logged-in host's employee id.
   *
   * @returns Employee id, or null when the user is not an employee.
   */
  async myEmployeeId(): Promise<string | null> {
    const principal = requirePrincipal();
    const me = await this.db.client.user.findFirst({
      where: { id: principal.userId },
      select: { employeeId: true },
    });
    return me?.employeeId ?? null;
  }

  /**
   * `GET /approvals/mine`: visits waiting for the logged-in host.
   *
   * @returns Oldest request first (no QR tokens: hosts don't print badges).
   */
  async pendingForMe(): Promise<VisitSummary[]> {
    const employeeId = await this.myEmployeeId();
    if (!employeeId) return [];
    const rows = await this.db.client.visit.findMany({
      where: { hostEmployeeId: employeeId, status: VisitStatus.PENDING_APPROVAL },
      include: SUMMARY_INCLUDE,
      orderBy: { approvalRequestedAt: 'asc' },
      take: LIST_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /**
   * The host's decision on a pending visit.
   *
   * @param visitId  - Visit id.
   * @param decision - APPROVE or REJECT.
   * @param remarks  - Optional note (stored on the approval row; not copied into the audit
   *                   record because it is free text that may hold personal data).
   * @returns The visit: CHECKED_IN (badge + QR) or REJECTED.
   * @throws AppException 404 VISIT_NOT_FOUND (also for another host's visit), 409 INVALID_STATE.
   * @sideeffect Audit `APPROVAL.APPROVED` + `VISIT.CHECKED_IN`, or `APPROVAL.REJECTED`.
   */
  async decide(
    visitId: string,
    decision: 'APPROVE' | 'REJECT',
    remarks?: string,
  ): Promise<VisitSummary> {
    const principal = requirePrincipal();
    const employeeId = await this.myEmployeeId();
    if (!employeeId) throw visitNotFound();
    const visit = await this.db.client.visit.findFirst({
      where: { id: visitId, hostEmployeeId: employeeId },
      include: { visitorType: { select: { maxDurationMinutes: true } }, site: true },
    });
    if (!visit) throw visitNotFound();
    if (visit.status !== VisitStatus.PENDING_APPROVAL)
      throw invalidState('This visit has already been decided.');
    const now = new Date();
    const approved = decision === 'APPROVE';
    await this.db.client.$transaction(async (tx) => {
      const { count } = await tx.approval.updateMany({
        where: { visitId, status: 'PENDING' },
        data: {
          status: approved ? 'APPROVED' : 'REJECTED',
          decidedAt: now,
          decidedByUserId: principal.userId,
          remarks: remarks?.trim() || null,
        },
      });
      if (count === 0) throw invalidState('This visit has already been decided.');
      const meta = {
        hasRemarks: !!remarks?.trim(),
        waitedSeconds: visit.approvalRequestedAt
          ? Math.round((now.getTime() - visit.approvalRequestedAt.getTime()) / 1000)
          : null,
      };
      if (approved) {
        const admission = await this.admissionData(
          tx,
          visit.site,
          visit.visitorType.maxDurationMinutes,
          now,
        );
        const label = visitAuditLabel(admission.badgeNo);
        await this.transition(tx, visit, VisitStatus.CHECKED_IN, admission, [
          {
            action: 'APPROVAL.APPROVED',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: label,
            meta,
          },
          {
            action: 'VISIT.CHECKED_IN',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: label,
            meta: { via: 'APPROVAL', badgeNo: admission.badgeNo },
          },
        ]);
      } else {
        await this.transition(tx, visit, VisitStatus.REJECTED, {}, [
          {
            action: 'APPROVAL.REJECTED',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: visitAuditLabel(null),
            meta,
          },
        ]);
      }
    });
    return this.summary(visit.id);
  }

  /* -------------------------------------------------------------------------------- lists -- */

  /**
   * `GET /visits/mine`: the signed-in host's visits created today and in the previous 7 days
   * (site timezone), newest first. Not site-scoped: a host sees every visit they host.
   *
   * @returns Up to 200 visits; empty when the user is not an employee.
   */
  async mineAsHost(): Promise<VisitSummary[]> {
    const employeeId = await this.myEmployeeId();
    if (!employeeId) return [];
    const tz = await this.timezone();
    const since = startOfLocalDay(addDays(localDate(new Date(), tz), -7), tz);
    const rows = await this.db.client.visit.findMany({
      where: { hostEmployeeId: employeeId, createdAt: { gte: since } },
      include: SUMMARY_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: SEARCH_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /** @returns Visitors on the premises now at the user's sites (evacuation list). */
  async inside(): Promise<VisitSummary[]> {
    const rows = await this.db.client.visit.findMany({
      where: { status: VisitStatus.CHECKED_IN, ...siteWhere() },
      include: SUMMARY_INCLUDE,
      orderBy: { checkInAt: 'desc' },
      take: LIST_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /** @returns Visits waiting for approval at the user's sites, oldest first. */
  async pending(): Promise<VisitSummary[]> {
    const rows = await this.db.client.visit.findMany({
      where: { status: VisitStatus.PENDING_APPROVAL, ...siteWhere() },
      include: SUMMARY_INCLUDE,
      orderBy: { approvalRequestedAt: 'asc' },
      take: LIST_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /**
   * `GET /visits`: today's log / search. Without dates and without `q` it lists today (site
   * timezone); with `q` and no dates it searches all dates.
   *
   * @param query - from/to (local dates), status, q (name, mobile or badge number).
   * @returns Up to 200 visits, newest first.
   */
  async search(query: {
    from?: string;
    to?: string;
    status?: VisitStatus;
    q?: string;
  }): Promise<VisitSummary[]> {
    const tz = await this.timezone();
    const today = localDate(new Date(), tz);
    const q = query.q?.trim();
    const from = query.from ?? (q || query.to ? undefined : today);
    const to = query.to ?? (query.from ? today : from);
    const createdAt =
      from || to
        ? {
            ...(from ? { gte: startOfLocalDay(from, tz) } : {}),
            ...(to ? { lt: startOfLocalDay(addDays(to, 1), tz) } : {}),
          }
        : undefined;
    const rows = await this.db.client.visit.findMany({
      where: {
        ...siteWhere(),
        ...(createdAt ? { createdAt } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(q
          ? {
              OR: [
                { visitor: { fullName: { contains: q, mode: 'insensitive' as const } } },
                { visitor: { mobile: { contains: q } } },
                // Custom/email identifiers (ADR-024); ID numbers only match their masked form.
                { visitor: { identifierDisplay: { contains: q, mode: 'insensitive' as const } } },
                { badgeNo: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      include: SUMMARY_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: SEARCH_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /**
   * `GET /visits/:id`: the visit with its answers and the form version they were captured with.
   *
   * @param id - Visit id.
   * @returns The detail.
   * @throws AppException 404 VISIT_NOT_FOUND (also outside the user's sites).
   * @sideeffect Queues `DATA_ACCESS.VISIT_VIEWED`.
   */
  async detail(id: string): Promise<VisitDetail> {
    const detail = await this.loadDetail(id);
    this.audit.recordAccess({
      action: 'DATA_ACCESS.VISIT_VIEWED',
      entity: 'Visit',
      entityId: detail.id,
      entityLabel: visitAuditLabel(detail.badgeNo),
    });
    return detail;
  }

  /**
   * Builds the `VisitDetail` of a visit at the user's sites (no access record).
   *
   * @param id - Visit id.
   * @returns The detail.
   * @throws AppException 404 VISIT_NOT_FOUND.
   */
  private async loadDetail(id: string): Promise<VisitDetail> {
    const row = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      include: {
        ...SUMMARY_INCLUDE,
        host: { select: { id: true, name: true, department: true, phone: true } },
        formVersion: { select: { definition: true } },
        approvals: {
          orderBy: { createdAt: 'asc' },
          include: { approver: { select: { name: true } } },
        },
      },
    });
    if (!row) throw visitNotFound();
    const [summary] = this.toSummaries([row]);
    if (!summary) throw visitNotFound();
    return {
      ...summary,
      customData: (row.customData ?? {}) as Record<string, unknown>,
      formDefinition: row.formVersion.definition as unknown as FormDefinition,
      approvals: row.approvals.map((a) => ({
        decision: a.status as 'PENDING' | 'APPROVED' | 'REJECTED',
        approverName: a.approver.name,
        decidedAt: a.decidedAt?.toISOString() ?? null,
        remarks: a.remarks,
      })),
      overrideReason: row.overrideReason,
      // Full number only for gate users (the "Call host" button); lists keep it masked.
      hostPhone: requirePrincipal().permissions.has('visit.checkin') ? row.host.phone : null,
    };
  }

  /* ------------------------------------------------------------------------------ helpers -- */

  /**
   * Loads one visit as a summary (after a write).
   *
   * @param id - Visit id (already access-checked by the caller).
   * @returns The summary.
   */
  async summary(id: string): Promise<VisitSummary> {
    const row = await this.db.client.visit.findFirst({ where: { id }, include: SUMMARY_INCLUDE });
    if (!row) throw visitNotFound();
    const [summary] = this.toSummaries([row]);
    if (!summary) throw visitNotFound();
    return summary;
  }

  private toSummaries(rows: SummaryRow[]): VisitSummary[] {
    const includeQr = requirePrincipal().permissions.has('visit.checkin');
    const now = new Date();
    return rows.map((r) => toVisitSummary(r, includeQr, now));
  }

  /**
   * The site of a check-in: the validated gate's site, else the user's only/first site.
   *
   * @throws AppException 409 GATE_INACTIVE when the device's gate (or its site) was deactivated
   *         (JwtAuthGuard accepted the header but recorded no location, ADR-027);
   *         400 GATE_REQUIRED when no site is known.
   */
  private async resolveSite(): Promise<SiteInfo> {
    const ctx = RequestContext.get();
    if (ctx.requestedGateId && !ctx.gateId) {
      // Falling back to the user's first site would check the visitor in at a gate that is
      // closed; the guard must choose an open gate instead.
      throw new AppException(
        HttpStatus.CONFLICT,
        OrgAdminErrorCode.GATE_INACTIVE,
        'This gate has been closed by an administrator. Choose another gate, then try again.',
      );
    }
    const siteId = ctx.siteId ?? requirePrincipal().siteIds[0];
    const site = siteId
      ? await this.db.client.site.findFirst({
          where: { id: siteId, isActive: true },
          select: { id: true, code: true, timezone: true },
        })
      : null;
    if (!site) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'GATE_REQUIRED',
        'Choose the gate this device is at, then try again.',
      );
    }
    return site;
  }

  /** @returns The timezone used for "today" in lists: the gate's site, else the first visible site. */
  private async timezone(): Promise<string> {
    const ctx = RequestContext.get();
    const sites = visibleSiteIds();
    const siteId = ctx.siteId ?? sites?.[0] ?? null;
    const site = await this.db.client.site.findFirst({
      where: siteId ? { id: siteId } : {},
      select: { timezone: true },
    });
    return site?.timezone ?? DEFAULT_TIMEZONE;
  }
}
