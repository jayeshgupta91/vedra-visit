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
 *   - Badge number from the `badge.numberFormat` config key (default `<SITE>-<YYMMDD>-<NNNN>`)
 *     with the sequence from `counters` (atomic upsert … RETURNING, site timezone date) and a
 *     random QR token are assigned only when the visitor is admitted.
 *   - Every query is tenant-scoped (TenantPrismaService) and site-scoped for guard routes.
 *   - A supervisor edit (`PATCH /visits/:id`, ADR-026) is planned by visit-edit.ts and applied
 *     with the same optimistic `WHERE status = <read status>` and `VISIT.EDITED` in one tx.
 *
 * Config Core (ADR-032): approval / photo / max duration are the visitor-type columns unless the
 * site or gate overrides them (`visit.requiresApproval`, `visit.photoRequired`,
 * `visit.maxDurationMinutes`); the overstay flag waits `visit.overstayGraceMinutes`; `showIf`
 * form rules see `visit.typeCode/siteCode/gateCode/purpose`; the visit records the check-in flow
 * (id + version) the device ran. After every committed write an SSE `visit.updated` (ids and
 * status only) is sent.
 *
 * Approvals (Step 5, ADR-034): approval-chain.service.ts picks the policy (or the implicit host
 * chain), opens steps, schedules step timeouts and routes APPROVAL_REQUESTED; this service owns
 * the visit status moves: admit, reject, escalate on timeout (APPROVAL_TIMEOUT task handler
 * registered here), the final-timeout actions, guard override and the any-of decision.
 * Decisions, timeouts, overrides and check-out undo lock the visit row (SELECT … FOR UPDATE).
 * Notifications: VISITOR_ARRIVED on admission, APPROVAL_DECIDED, APPROVAL_TIMEOUT,
 * VISITOR_CHECKED_OUT go through the notification router in the same transaction.
 *
 * Check-out (Step 6): the QR token is KEPT (lookups only match CHECKED_IN visits, so a second
 * scan still answers 404) so that `POST /visits/:id/checkout/undo` can restore the visit within
 * `visit.checkoutUndoSeconds`; anonymisation clears it. An offline-queued check-out may carry
 * `clientCheckedOutAt` (validated by effectiveCheckoutTime in visit-state.ts).
 *
 * Expiry: a request nobody answered ends as EXPIRED after the site's day is over (PENDING_EXPIRY
 * job, {@link VisitsService.expirePending}, `visit.expirePendingAtDayEnd`).
 *
 * A visit counts for the visitor (`visit_count`, `last_visit_at`: "repeat visitor" in approval
 * rules and on the lookup) only when it is admitted, in admissionData(), which every admission
 * path runs exactly once.
 *
 * Writes run through `TenantPrismaService.write`, which repeats the transaction after a deadlock:
 * variables a transaction sets for the code after it are reset at the start of each attempt.
 *
 * "Met host" (ADR-050): the visit's own host confirms the meeting (`markHostMet`, audited
 * `VISIT.HOST_MET`); summaries carry `hostMetAt` only where `visit.hostConfirmsMeeting` is on at
 * the visit's site. Check-out is never blocked by it (the guard only sees a warning).
 */
import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  type ApprovalChain,
  type ApprovalChainStep,
  ApprovalErrorCode,
  type Checkout,
  type CreateVisit,
  ErrorCode,
  type EditVisit,
  type FormDefinition,
  type FormRuleContext,
  HostMetErrorCode,
  BadgeShareErrorCode,
  type HostVisitPage,
  type HostVisitQuery,
  InviteErrorCode,
  LookupErrorCode,
  OrgAdminErrorCode,
  type VisitDetail,
  passMobileText,
  VisitStatus,
  type VisitSummary,
  buildCustomDataSchema,
  formatBadgeNumber,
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
import { ACCESS_DEDUPE_MS, AuditService } from '../audit/audit.service.js';
import type { AuditEvent } from '../audit/audit.types.js';
import { CheckinFlowsService } from '../config-studio/checkin-flows.service.js';
import { ConfigService } from '../config/config.service.js';
import { EventsHub } from '../events/events-hub.service.js';
import { type InviteRefresh, refreshInviteStatus } from '../invites/invite-status.js';
import { type InviteArrival, InvitesService } from '../invites/invites.service.js';
import { type ResolvedIdentifier, VisitorsService } from '../visitors/visitors.service.js';
import { NotificationRouter } from '../notifications/notification-router.service.js';
import { NotificationSender } from '../notifications/notification-sender.service.js';
import { type ClaimedTask, SchedulerService } from '../scheduler/scheduler.service.js';
import {
  AfterCommit,
  ApprovalChainService,
  type Chain,
  type ChainVisit,
} from './approval-chain.service.js';
import {
  type ApproverIdentity,
  afterApproval,
  afterTimeout,
  afterSkip,
  canDecideRow,
} from './approval-engine.js';
import { planVisitEdit, visitNotEditable } from './visit-edit.js';
import { visitAuditLabel } from './visit-label.js';
import {
  InvalidTransitionError,
  assertTransition,
  checkoutUndoWindow,
  effectiveCheckoutTime,
  isOverstay,
  pendingExpiryCutoff,
} from './visit-state.js';

export { visitAuditLabel } from './visit-label.js';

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
/** Waiting visits read per page by the expiry job. */
const EXPIRE_BATCH = 200;
/** Visits the expiry job closes per site and run; the next run (5 minutes later) continues. */
const EXPIRE_MAX_PER_SITE = 1000;

/**
 * Statuses of invited people who never reached the gate (ADR-038). The gate log, search and the
 * host's "my visitors" leave them out unless a status filter asks for them; their own lists are
 * `GET /visits/expected` and `GET /invites/mine`.
 */
const PRE_ARRIVAL_STATUSES: VisitStatus[] = [
  VisitStatus.INVITED,
  VisitStatus.CANCELLED,
  VisitStatus.NO_SHOW,
];

/** The site a visit belongs to, with what badge numbering needs. */
interface SiteInfo {
  id: string;
  code: string;
  timezone: string;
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
 * @param graceMinutes - `visit.overstayGraceMinutes` of the visit's site (0 = flag at once).
 * @param includeMobile - The caller holds `visitor.mobile_view` (ADR-049): add the full number.
 * @param hostMetOn - `visit.hostConfirmsMeeting` of the visit's site (ADR-050): add `hostMetAt`.
 * @returns The contract shape; `mobileMasked` always, `mobile` only with `includeMobile`,
 *          `hostMetAt` only with `hostMetOn` (absent = the screens hide the feature).
 */
export function toVisitSummary(
  row: SummaryRow,
  includeQr: boolean,
  now = new Date(),
  graceMinutes = 0,
  includeMobile = false,
  hostMetOn = false,
): VisitSummary {
  return {
    id: row.id,
    status: row.status as VisitStatus,
    badgeNo: row.badgeNo,
    // The token stays on a checked-out visit (undo window) but is only shown while it is valid.
    qrToken: includeQr && row.status === VisitStatus.CHECKED_IN ? row.qrToken : null,
    visitor: {
      id: row.visitor.id,
      fullName: row.visitor.fullName,
      mobileMasked: maskMobile(row.visitor.mobile) ?? '',
      // Guards (no visitor.mobile_view) never receive the number; an anonymised visitor has ''.
      ...(includeMobile && row.visitor.mobile ? { mobile: row.visitor.mobile } : {}),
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
    // Overstay once expected-out + grace has passed: shift "now" back by the grace.
    overstay: isOverstay(row, new Date(now.getTime() - graceMinutes * 60_000)),
    approvalRequestedAt: row.approvalRequestedAt?.toISOString() ?? null,
    inviteId: row.inviteId,
    ...(hostMetOn ? { hostMetAt: row.hostMetAt?.toISOString() ?? null } : {}),
  };
}

/** Visit lifecycle, lists and detail. */
@Injectable()
export class VisitsService implements OnModuleInit {
  private readonly logger = new Logger(VisitsService.name);

  /**
   * @param db        - Tenant-scoped Prisma client.
   * @param audit     - Audit writer.
   * @param visitors  - Watchlist matching.
   * @param env       - ID_HASH_KEY.
   * @param config    - Config Core resolver.
   * @param events    - SSE hub (after-commit notifications).
   * @param flows     - Check-in flow resolver.
   * @param chain     - Approval chain runtime.
   * @param router    - Notification router.
   * @param sender    - Outbox delivery kick.
   * @param scheduler - APPROVAL_TIMEOUT and PENDING_EXPIRY handler registration.
   * @param invites   - Arrival checks of invited visitors (ADR-038).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly visitors: VisitorsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly config: ConfigService,
    private readonly events: EventsHub,
    private readonly flows: CheckinFlowsService,
    private readonly chain: ApprovalChainService,
    private readonly router: NotificationRouter,
    private readonly sender: NotificationSender,
    private readonly scheduler: SchedulerService,
    private readonly invites: InvitesService,
  ) {}

  /** Registers the approval step timeout and the pending-visit expiry handlers. */
  onModuleInit(): void {
    this.scheduler.register('APPROVAL_TIMEOUT', (task, now) => this.onApprovalTimeout(task, now));
    this.scheduler.register('PENDING_EXPIRY', (_task, now) => this.expirePending(now));
  }

  /**
   * The visit flags of a type at a site/gate: config overrides (null = no override) win over the
   * visitor-type columns. A type with its maximum stay switched off has no limit (null), whatever
   * `visit.maxDurationMinutes` says: the override only changes the length (ADR-065).
   */
  private async visitFlags(
    type: {
      requiresApproval: boolean;
      photoRequired: boolean;
      maxDurationMinutes: number;
      maxStayEnabled: boolean;
    },
    siteId: string,
    gateId: string | null,
  ): Promise<{
    requiresApproval: boolean;
    photoRequired: boolean;
    maxDurationMinutes: number | null;
  }> {
    const scope = { siteId, gateId };
    const [requiresApproval, photoRequired, maxDurationMinutes] = await Promise.all([
      this.config.resolve('visit.requiresApproval', scope),
      this.config.resolve('visit.photoRequired', scope),
      this.config.resolve('visit.maxDurationMinutes', scope),
    ]);
    return {
      requiresApproval: requiresApproval ?? type.requiresApproval,
      photoRequired: photoRequired ?? type.photoRequired,
      maxDurationMinutes: type.maxStayEnabled
        ? (maxDurationMinutes ?? type.maxDurationMinutes)
        : null,
    };
  }

  /**
   * Sends `visit.updated` for a committed change (ids + status only, no personal data).
   *
   * @param approvers - Approvers whose request ended without their answer: their lists refresh
   *                    too (they may hold neither visit.view nor be the host).
   */
  private notify(
    visit: { id: string; siteId: string; hostEmployeeId: string },
    status: VisitStatus,
    approvers?: { employeeIds: string[]; userIds: string[] },
  ): void {
    this.events.visitUpdated(RequestContext.requireTenantId(), {
      visitId: visit.id,
      siteId: visit.siteId,
      status,
      hostEmployeeId: visit.hostEmployeeId,
      approvers,
    });
  }

  /** `showIf` context of a visit (codes only). */
  private async ruleContext(
    typeCode: string,
    site: { code: string },
    gateId: string | null,
    purpose: string,
  ): Promise<FormRuleContext> {
    const gate = gateId
      ? await this.db.client.gate.findFirst({ where: { id: gateId }, select: { code: true } })
      : null;
    return { visit: { typeCode, siteCode: site.code, gateCode: gate?.code ?? null, purpose } };
  }

  /* ---------------------------------------------------------------------------- check-in -- */

  /**
   * Checks a visitor in (`POST /visits`).
   *
   * With `inviteVisitId` (Phase 2 Step 8, ADR-038) this is the arrival of an invited person:
   * the same checks and writes, but the INVITED visit row is updated instead of a new row
   * created, `invite.autoApprove` may skip the approval (`APPROVAL.AUTO_APPROVED` rule
   * `invite.autoApprove`, `VISIT.CHECKED_IN` via INVITE), every record carries `meta.inviteId`,
   * and the invite's status is refreshed in the same transaction.
   *
   * @param body - Validated request.
   * @returns The visit: CHECKED_IN (badge + QR) or PENDING_APPROVAL.
   * @throws AppException 404 INVITE_VISITOR_NOT_FOUND, 409 INVITE_MISMATCH /
   *         INVITE_NOT_ACTIVE / INVITE_NOT_ARRIVABLE (arrival only),
   *         404 VISITOR_TYPE_NOT_FOUND / HOST_NOT_FOUND, 409 FORM_OUTDATED,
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
    const flags = await this.visitFlags(type, site.id, ctx.gateId ?? null);
    const { customData, profileData, idNumberMasked, idNumberHash } = this.prepareCustomData(
      definition,
      body.customData,
      await this.ruleContext(type.code, site, ctx.gateId ?? null, body.purpose),
    );
    const purposeItemId = body.purposeItemId ? await this.purposeItem(body.purposeItemId) : null;
    const flow = await this.flows.resolve({
      visitorTypeId: type.id,
      siteId: site.id,
      gateId: ctx.gateId ?? null,
    });

    const host = await this.db.client.employee.findFirst({
      where: { id: body.hostEmployeeId, isActive: true },
      select: { id: true, department: true, isActive: true },
    });
    if (!host) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'HOST_NOT_FOUND',
        'The selected host is not available. Choose another host.',
      );
    }
    // Arrival of an invited person (ADR-038): the INVITED visit row becomes this check-in. Same
    // site, type and host as the invite, inside the arrival window; checked again (status) by
    // the optimistic update in the transaction.
    const invite = body.inviteVisitId
      ? await this.invites.arrivalContext(
          body.inviteVisitId,
          { siteId: site.id, visitorTypeId: type.id, hostEmployeeId: host.id },
          new Date(),
        )
      : null;

    // The configured identifier (ADR-024): the mobile by default, else `body.identifier`. The
    // contact mobile may be left out by a guard who only saw it masked (ADR-053): the invite's
    // number for an arrival, else the stored number of the visitor the identifier matches.
    const contact = await this.visitors.resolveCheckInContact(body, invite?.inviteeMobile ?? null);
    const identifier = contact.identifier;
    const existing = await this.db.client.visitor.findFirst({
      where: { identifierType: identifier.type, identifierValue: identifier.value },
      select: { id: true, photoFileId: true, visitCount: true, lastVisitAt: true },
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
      await this.assertPhotoFree(body.photoFileId, existing?.id ?? null);
    }
    // A repeat visitor's last photo is reused when no new one is taken.
    const photoFileId = body.photoFileId ?? existing?.photoFileId ?? null;
    if (flags.photoRequired && !photoFileId) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'PHOTO_REQUIRED',
        'A photo is required for this visitor type.',
      );
    }

    // The contact mobile is always checked, plus every ID hash we have (form field, identifier).
    const hit = await this.visitors.watchlistMatch(
      contact.mobile,
      idNumberHash,
      identifier.idNumberHash,
    );
    const now = new Date();
    const base = {
      id: invite?.visitId ?? uuidv7(),
      tenantId,
      siteId: site.id,
      visitorTypeId: type.id,
      formVersionId: form.id,
      hostEmployeeId: host.id,
      purpose: body.purpose,
      purposeItemId,
      // The flow the device ran (null = the built-in default flow).
      checkinFlowId: flow.flowId,
      flowVersion: flow.version,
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
      // An invited visit was created with the invite; from its arrival on it is a gate visit
      // like any other, so today's log, "mine" and retention count it from now (ADR-038).
      createdAt: now,
    };
    const visitorArgs = {
      identifier,
      mobile: contact.mobile,
      fullName: body.fullName,
      photoFileId,
      typeId: type.id,
      typeCode: type.code,
      hostId: host.id,
      profileData,
    };

    const fromStatus = invite ? VisitStatus.INVITED : null;
    // `mobileFrom` (INPUT / INVITE / VISITOR) records whether the guard typed the number or the
    // server supplied it; never the number itself.
    const inviteMeta = invite ? { inviteId: invite.inviteId } : {};
    const visitMeta = { mobileFrom: contact.mobileFrom, ...inviteMeta };
    let inviteRefresh: InviteRefresh | null = null;
    if (hit?.action === 'BLOCK') {
      // An invitation never bypasses the watchlist: the invited visit is refused like a walk-in.
      assertTransition(fromStatus, VisitStatus.BLOCKED);
      await this.db.write(async (tx) => {
        inviteRefresh = null;
        const visitor = await this.upsertVisitor(tx, { ...visitorArgs, remember: false });
        await this.putVisit(tx, invite, {
          ...base,
          visitorId: visitor.id,
          status: VisitStatus.BLOCKED,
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
          meta: { visitorType: type.code, watchlistEntryId: hit.id, ...visitMeta },
        });
        if (invite)
          inviteRefresh = await refreshInviteStatus(
            tx,
            this.audit,
            invite.inviteId,
            now,
            'ARRIVAL',
          );
      });
      this.notify({ id: base.id, siteId: site.id, hostEmployeeId: host.id }, VisitStatus.BLOCKED);
      this.notifyInvite(inviteRefresh);
      throw new AppException(
        HttpStatus.CONFLICT,
        'WATCHLIST_BLOCKED',
        'Entry refused: this visitor is on the watchlist. Contact the security supervisor.',
        { visitId: base.id },
      );
    }

    // Who approves (policy, implicit host chain, auto-approve or nobody): decided before the
    // transaction because it reads policies and config only. An invited visitor skips it when
    // `invite.autoApprove` is on, except on a watchlist ALERT: then the normal rules decide, so a
    // flagged person never walks in on an invitation alone (ADR-038).
    const inviteAuto = !!invite && invite.autoApprove && hit?.action !== 'ALERT';
    const plan = inviteAuto
      ? null
      : await this.chain.plan({
          type,
          site,
          gateId: ctx.gateId ?? null,
          purpose: body.purpose,
          host,
          visitor: existing
            ? { visitCount: existing.visitCount, lastVisitAt: existing.lastVisitAt }
            : null,
          watchlist: hit?.action === 'ALERT' ? 'ALERT' : 'NONE',
          now,
        });
    const status = plan?.kind === 'CHAIN' ? VisitStatus.PENDING_APPROVAL : VisitStatus.CHECKED_IN;
    assertTransition(fromStatus, status);
    const after = new AfterCommit();
    let finalStatus: VisitStatus = status;
    await this.db.write(async (tx) => {
      after.clear();
      finalStatus = status;
      inviteRefresh = null;
      const visitor = await this.upsertVisitor(tx, { ...visitorArgs, remember: true });
      if (status === VisitStatus.CHECKED_IN) {
        const admission = await this.admissionData(
          tx,
          site,
          visitor.id,
          flags.maxDurationMinutes,
          now,
        );
        await this.putVisit(tx, invite, { ...base, ...admission, visitorId: visitor.id, status });
        if (plan?.kind === 'AUTO') {
          await this.audit.record(tx, {
            action: 'APPROVAL.AUTO_APPROVED',
            entity: 'Visit',
            entityId: base.id,
            entityLabel: visitAuditLabel(admission.badgeNo),
            meta: {
              policyId: plan.policy.id,
              policyVersion: plan.policy.version,
              rule: 'autoApproveIf',
              ...inviteMeta,
            },
          });
        } else if (inviteAuto) {
          await this.audit.record(tx, {
            action: 'APPROVAL.AUTO_APPROVED',
            entity: 'Visit',
            entityId: base.id,
            entityLabel: visitAuditLabel(admission.badgeNo),
            meta: { rule: 'invite.autoApprove', ...inviteMeta },
          });
        }
        await this.audit.record(tx, {
          action: 'VISIT.CHECKED_IN',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(admission.badgeNo),
          meta: {
            via: inviteAuto ? 'INVITE' : plan?.kind === 'AUTO' ? 'AUTO_APPROVE' : 'DIRECT',
            visitorType: type.code,
            formVersion: form.version,
            badgeNo: admission.badgeNo,
            ...visitMeta,
          },
        });
        // The host is told "your visitor is here" (also for an auto-approved invited visitor).
        await this.notifyArrived(
          tx,
          { id: base.id, siteId: site.id, hostEmployeeId: host.id },
          now,
        );
      } else if (plan?.kind === 'CHAIN') {
        await this.putVisit(tx, invite, {
          ...base,
          visitorId: visitor.id,
          status,
          approvalRequestedAt: now,
        });
        await this.audit.record(tx, {
          action: 'VISIT.APPROVAL_REQUESTED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: {
            visitorType: type.code,
            formVersion: form.version,
            hostEmployeeId: host.id,
            ...(plan.chain.policy
              ? { policyId: plan.chain.policy.id, policyVersion: plan.chain.policy.version }
              : {}),
            ...visitMeta,
          },
        });
        const chainVisit = { id: base.id, siteId: site.id, hostEmployeeId: host.id, badgeNo: null };
        finalStatus = await this.continueChain(tx, chainVisit, plan.chain, 0, now, after);
      }
      if (hit?.action === 'ALERT') {
        await this.audit.record(tx, {
          action: 'WATCHLIST.MATCHED',
          entity: 'Visit',
          entityId: base.id,
          entityLabel: visitAuditLabel(null),
          meta: { action: 'ALERT', watchlistEntryId: hit.id },
        });
        await this.router.dispatch(
          tx,
          'WATCHLIST_HIT',
          { visitId: base.id, siteId: site.id, hostEmployeeId: host.id },
          now,
        );
      }
      if (invite)
        inviteRefresh = await refreshInviteStatus(tx, this.audit, invite.inviteId, now, 'ARRIVAL');
    });
    after.run();
    this.notify({ id: base.id, siteId: site.id, hostEmployeeId: host.id }, finalStatus);
    this.notifyInvite(inviteRefresh);
    this.sender.kick();
    return this.summary(base.id);
  }

  /**
   * Writes the visit of a check-in: a new row for a walk-in, or the invited person's INVITED row
   * (ADR-038) with an optimistic `WHERE status = INVITED`, so a double tap or a second gate
   * cannot admit the same invitation twice.
   *
   * @param tx     - The check-in transaction.
   * @param invite - The arrival, or null for a walk-in.
   * @param data   - The full visit row (id = the invited visit's id for an arrival).
   * @throws AppException 409 INVITE_NOT_ACTIVE when the invited visit moved on meanwhile.
   */
  private async putVisit(
    tx: Tx,
    invite: InviteArrival | null,
    data: Prisma.VisitUncheckedCreateInput,
  ): Promise<void> {
    if (!invite) {
      await tx.visit.create({ data });
      return;
    }
    // id and tenant never change; everything else is the check-in's data.
    const { id: _id, tenantId: _tenantId, ...columns } = data;
    const { count } = await tx.visit.updateMany({
      where: { id: invite.visitId, status: VisitStatus.INVITED },
      data: columns,
    });
    if (count !== 1) {
      throw new AppException(
        HttpStatus.CONFLICT,
        InviteErrorCode.INVITE_NOT_ACTIVE,
        'This invitation has already been used or cancelled.',
      );
    }
  }

  /**
   * A photo stays with one person: a photo id taken from another visitor's screen or an old
   * request would put the wrong face on the badge. A photo no visit uses yet is fine whoever
   * uploaded it (the guards may change shift between the photo and the check-in).
   *
   * @param photoFileId - Photo of the check-in.
   * @param visitorId   - The known visitor of this check-in, or null for a new one.
   * @throws AppException 400 PHOTO_NOT_FOUND (the same answer as for an unknown photo).
   */
  private async assertPhotoFree(photoFileId: string, visitorId: string | null): Promise<void> {
    const [visitor, visit] = await Promise.all([
      this.db.client.visitor.findFirst({
        where: { photoFileId, ...(visitorId ? { id: { not: visitorId } } : {}) },
        select: { id: true },
      }),
      this.db.client.visit.findFirst({
        where: { photoFileId, ...(visitorId ? { visitorId: { not: visitorId } } : {}) },
        select: { id: true },
      }),
    ]);
    if (visitor || visit) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'PHOTO_NOT_FOUND',
        'This photo belongs to another visitor. Take the photo again.',
      );
    }
  }

  /** After commit: `invite.updated` for the invite of an arrival (ids only). */
  private notifyInvite(refresh: InviteRefresh | null): void {
    if (refresh) this.events.inviteUpdated(RequestContext.requireTenantId(), refresh);
  }

  /** Routes VISITOR_ARRIVED (the host's "your visitor is here"). */
  private async notifyArrived(
    tx: Tx,
    visit: { id: string; siteId: string; hostEmployeeId: string },
    now: Date,
  ): Promise<void> {
    await this.router.dispatch(
      tx,
      'VISITOR_ARRIVED',
      { visitId: visit.id, siteId: visit.siteId, hostEmployeeId: visit.hostEmployeeId },
      now,
    );
  }

  /**
   * Checks a picked purpose is an active item of the PURPOSE lookup list.
   *
   * @returns The item id.
   * @throws AppException 400 PURPOSE_NOT_FOUND.
   */
  private async purposeItem(id: string): Promise<string> {
    const item = await this.db.client.lookupItem.findFirst({
      where: { id, isActive: true, list: { code: 'PURPOSE', isActive: true } },
      select: { id: true },
    });
    if (!item) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        LookupErrorCode.PURPOSE_NOT_FOUND,
        'This purpose is no longer available. Choose another one.',
      );
    }
    return item.id;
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
    context: FormRuleContext,
  ): {
    customData: Record<string, unknown>;
    profileData: Record<string, unknown>;
    idNumberMasked: string | null;
    idNumberHash: string | null;
  } {
    // Hidden fields (showIf false) are ignored and dropped, exactly as the guard app does.
    const parsed = buildCustomDataSchema(definition, context).safeParse(raw);
    if (!parsed.success) {
      throw new ValidationFailedException(
        toValidationIssues(parsed.error.issues).map((i) => ({
          ...i,
          path: i.path ? `customData.${i.path}` : 'customData',
        })),
      );
    }
    const values = parsed.data;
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
   * identifier; a changed contact mobile is updated on the existing visitor. The visit itself is
   * counted in {@link admissionData}, only once the visitor is admitted.
   *
   * @param args - `remember` false (a BLOCKED attempt): no profile or last type / host update.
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
      remember: boolean;
    },
  ): Promise<{ id: string }> {
    const tenantId = RequestContext.requireTenantId();
    const find = () =>
      tx.visitor.findFirst({
        where: {
          identifierType: args.identifier.type,
          identifierValue: args.identifier.value,
        },
        select: { id: true, profile: true },
      });
    const lastUsed = args.remember
      ? { lastVisitorTypeId: args.typeId, lastHostEmployeeId: args.hostId }
      : {};
    let existing = await find();
    if (!existing) {
      const id = uuidv7();
      // skipDuplicates: two gates may register the same new visitor at the same moment. The
      // second insert waits for the first transaction and then writes nothing, so the check-in
      // goes on with the row the other gate saved (a unique violation would abort it: 500).
      const { count } = await tx.visitor.createMany({
        data: [
          {
            id,
            tenantId,
            mobile: args.mobile,
            identifierType: args.identifier.type,
            identifierValue: args.identifier.value,
            identifierDisplay: args.identifier.display,
            fullName: args.fullName,
            photoFileId: args.photoFileId,
            visitCount: 0,
            profile: (args.remember
              ? { [args.typeCode]: args.profileData }
              : {}) as Prisma.InputJsonValue,
            ...lastUsed,
          },
        ],
        skipDuplicates: true,
      });
      if (count === 1) return { id };
      existing = await find();
      if (!existing) throw new Error('Visitor was neither created nor found');
    }
    const profile = { ...((existing.profile ?? {}) as Record<string, unknown>) };
    if (args.remember) profile[args.typeCode] = args.profileData;
    await tx.visitor.update({
      where: { id: existing.id },
      data: {
        fullName: args.fullName,
        mobile: args.mobile,
        identifierDisplay: args.identifier.display,
        ...(args.photoFileId ? { photoFileId: args.photoFileId } : {}),
        ...lastUsed,
        ...(args.remember ? { profile: profile as Prisma.InputJsonValue } : {}),
      },
    });
    return { id: existing.id };
  }

  /**
   * The columns set when a visitor is admitted: badge number, QR token, times. Also counts the
   * visit for the visitor: a request that was rejected, blocked, expired or is still waiting is
   * not a visit, and must not make somebody a "repeat visitor" for `autoApproveIf`.
   *
   * @param site               - Visit site (code + timezone for the badge number).
   * @param visitorId          - The visitor being admitted.
   * @param maxDurationMinutes - Maximum stay (expected check-out); null = no limit.
   * @param now                - Check-in time.
   * @returns Column values for the visit.
   * @sideeffect `visitors.visit_count` + 1 and `last_visit_at` in the caller's transaction, so
   *             a lost race (INVALID_STATE) rolls the count back too.
   */
  private async admissionData(
    tx: Tx,
    site: SiteInfo,
    visitorId: string,
    maxDurationMinutes: number | null,
    now: Date,
  ): Promise<{ badgeNo: string; qrToken: string; checkInAt: Date; expectedOutAt: Date | null }> {
    await tx.visitor.update({
      where: { id: visitorId },
      data: { visitCount: { increment: 1 }, lastVisitAt: now },
    });
    const badgeNo = await this.nextBadgeNo(tx, site, now);
    return {
      badgeNo,
      qrToken: newQrToken(),
      checkInAt: now,
      expectedOutAt:
        maxDurationMinutes === null ? null : new Date(now.getTime() + maxDurationMinutes * 60_000),
    };
  }

  /**
   * Allocates the next badge number of the site's local day.
   * INSERT … ON CONFLICT DO UPDATE … RETURNING takes a row lock, so two gates admitting at the
   * same second still get distinct, gap-free numbers; a rolled-back check-in rolls the counter
   * back too. Raw SQL is not tenant-scoped, so tenant_id is set explicitly.
   *
   * @returns e.g. `HQ-261218-0007` (format: config key `badge.numberFormat`).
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
    const pattern = await this.config.resolve('badge.numberFormat', { siteId: site.id });
    return formatBadgeNumber(pattern, site.code, day, seq);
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
   * Checks a visitor out by badge QR or visit id. A QR lookup only matches CHECKED_IN visits, so
   * a badge can't be used twice (a second scan answers 404); the token itself is kept for the
   * undo window. A check-out sent from the offline queue (it carries `clientCheckedOutAt`) whose
   * badge was meanwhile checked out answers 409 INVALID_STATE instead: the queue treats that as
   * "already done", while a 404 told the guard the badge was unknown.
   *
   * @param body - `{ qrToken }` or `{ visitId }`, optional `clientCheckedOutAt` (offline queue).
   * @returns The checked-out visit.
   * @throws AppException 404 VISIT_NOT_FOUND, 409 INVALID_STATE.
   * @sideeffect Audit `VISIT.CHECKED_OUT` (method QR/MANUAL, duration, client time when used);
   *             VISITOR_CHECKED_OUT routed; open ladders of the visit cancelled.
   */
  async checkout(body: Checkout): Promise<VisitSummary> {
    const ctx = RequestContext.get();
    const principal = requirePrincipal();
    const byQr = 'qrToken' in body;
    const visit = await this.db.client.visit.findFirst({
      where: {
        ...(byQr
          ? { qrToken: body.qrToken, status: VisitStatus.CHECKED_IN }
          : { id: body.visitId }),
        ...siteWhere(),
      },
      select: {
        id: true,
        status: true,
        badgeNo: true,
        checkInAt: true,
        siteId: true,
        hostEmployeeId: true,
      },
    });
    if (!visit) {
      if (byQr && body.clientCheckedOutAt) {
        const done = await this.db.client.visit.count({
          where: { qrToken: body.qrToken, status: VisitStatus.CHECKED_OUT, ...siteWhere() },
        });
        if (done > 0) throw invalidState('This visitor has already been checked out.');
      }
      throw visitNotFound();
    }
    const serverNow = new Date();
    const maxHours = await this.config.resolve('visit.offlineCheckoutMaxHours', {
      siteId: visit.siteId,
    });
    const clientAt = body.clientCheckedOutAt ? new Date(body.clientCheckedOutAt) : null;
    const time = effectiveCheckoutTime({
      serverNow,
      checkInAt: visit.checkInAt,
      clientAt,
      maxHours,
    });
    const now = time.at;
    await this.db.write(async (tx) => {
      await this.transition(
        tx,
        visit,
        VisitStatus.CHECKED_OUT,
        {
          checkOutAt: now,
          checkOutGateId: ctx.gateId,
          checkOutBy: principal.userId,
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
              ...(clientAt
                ? {
                    clientCheckedOutAt: clientAt.toISOString(),
                    receivedAt: serverNow.toISOString(),
                    clientTimeUsed: time.usedClientTime,
                  }
                : {}),
            },
          },
        ],
      );
      await this.router.cancelVisitLadders(tx, visit.id);
      await this.router.dispatch(
        tx,
        'VISITOR_CHECKED_OUT',
        { visitId: visit.id, siteId: visit.siteId, hostEmployeeId: visit.hostEmployeeId },
        serverNow,
      );
    });
    this.notify(visit, VisitStatus.CHECKED_OUT);
    this.sender.kick();
    return this.summary(visit.id);
  }

  /**
   * Reverses a check-out made by mistake (`POST /visits/:id/checkout/undo`, visit.checkout),
   * within `visit.checkoutUndoSeconds` of it. The visit is CHECKED_IN again with its badge,
   * QR token and expected check-out; the check-out columns are cleared.
   *
   * @param id     - Visit id.
   * @param reason - Mandatory (≥ 5 chars, validated by the controller).
   * @returns The visit, checked in again.
   * @throws 404 VISIT_NOT_FOUND (also outside the user's sites), 409 INVALID_STATE (not checked
   *         out), 409 UNDO_WINDOW_PASSED.
   * @sideeffect Audit `VISIT.CHECKOUT_UNDONE` with the reason (the only CHECKED_OUT → CHECKED_IN
   *             move, see visit-state.ts).
   */
  async undoCheckout(id: string, reason: string): Promise<VisitSummary> {
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      select: {
        id: true,
        status: true,
        badgeNo: true,
        siteId: true,
        hostEmployeeId: true,
        checkOutAt: true,
        checkInGateId: true,
      },
    });
    if (!visit) throw visitNotFound();
    if (visit.status !== VisitStatus.CHECKED_OUT)
      throw invalidState('Only a checked-out visit can be restored.');
    const seconds = await this.config.resolve('visit.checkoutUndoSeconds', {
      siteId: visit.siteId,
      gateId: RequestContext.get().gateId ?? visit.checkInGateId,
    });
    const until = checkoutUndoWindow(visit, seconds);
    if (!until || Date.now() > until.getTime()) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'UNDO_WINDOW_PASSED',
        'This check-out can no longer be undone. Check the visitor in again instead.',
      );
    }
    await this.db.write(async (tx) => {
      await this.chain.lockVisit(tx, visit.id);
      const { count } = await tx.visit.updateMany({
        where: { id: visit.id, status: VisitStatus.CHECKED_OUT },
        data: {
          status: VisitStatus.CHECKED_IN,
          checkOutAt: null,
          checkOutGateId: null,
          checkOutBy: null,
        },
      });
      if (count !== 1) throw invalidState();
      await this.audit.record(tx, {
        action: 'VISIT.CHECKOUT_UNDONE',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: visitAuditLabel(visit.badgeNo),
        reason,
        meta: {
          checkedOutAt: visit.checkOutAt?.toISOString() ?? null,
          secondsAfterCheckout: visit.checkOutAt
            ? Math.round((Date.now() - visit.checkOutAt.getTime()) / 1000)
            : null,
        },
      });
    });
    this.notify(visit, VisitStatus.CHECKED_IN);
    return this.summary(visit.id);
  }

  /* ---------------------------------------------------------------------------- pass PDF -- */

  /**
   * `POST /visits/:id/badge/pdf` (ADR-064): allows and records a PDF of the visitor pass that the
   * guard is about to share. The web app draws the file; nothing is stored here.
   *
   * @param id - Visit id.
   * @throws AppException 404 VISIT_NOT_FOUND, 403 BADGE_SHARE_DISABLED (`badge.shareEnabled` off at
   *         the visit's site), 409 INVALID_STATE (not inside: the QR code no longer works).
   * @sideeffect Audit `VISIT.BADGE_PDF_CREATED`, written before the file is made.
   */
  async recordBadgePdf(id: string): Promise<void> {
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      select: { id: true, status: true, badgeNo: true, siteId: true },
    });
    if (!visit) throw visitNotFound();
    if (!(await this.config.resolve('badge.shareEnabled', { siteId: visit.siteId }))) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        BadgeShareErrorCode.BADGE_SHARE_DISABLED,
        'Sharing the visitor pass is switched off for this site.',
      );
    }
    if (visit.status !== VisitStatus.CHECKED_IN)
      throw invalidState('The pass can only be shared while the visitor is inside.');
    // No business row changes, so there is no transaction to join.
    await this.audit.recordOutcome({
      action: 'VISIT.BADGE_PDF_CREATED',
      entity: 'Visit',
      entityId: visit.id,
      entityLabel: visitAuditLabel(visit.badgeNo),
    });
  }

  /* ----------------------------------------------------------------------------- met host -- */

  /**
   * "Met host" (`POST /visits/:id/met`, ADR-050): the visit's own host confirms in the app that
   * the visitor has met them. One tap, no note; the time and the host's user are recorded.
   *
   * Who: only the host the visit is for (the employee linked to the caller's user). Admins and
   * other hosts hold approval.decide too, but confirming a meeting someone else had would make
   * the guard's "Met host" meaningless, so they get 403. Not site-scoped, like `GET /visits/mine`:
   * a host sees every visit they host. Idempotent: a visit already marked is returned unchanged
   * (a double tap or a retry after a lost answer must not fail or write a second audit row).
   *
   * @param id - Visit id.
   * @returns The visit with `hostMetAt`.
   * @throws AppException 404 VISIT_NOT_FOUND, 403 NOT_YOUR_VISIT, 403 HOST_MEET_DISABLED
   *         (`visit.hostConfirmsMeeting` off at the visit's site), 409 INVALID_STATE (not inside).
   * @sideeffect Sets `host_met_at` / `host_met_by`; audit `VISIT.HOST_MET` in the same
   *             transaction; SSE `visit.updated` after commit (the guard's lists refetch).
   */
  async markHostMet(id: string): Promise<VisitSummary> {
    const principal = requirePrincipal();
    const visit = await this.db.client.visit.findFirst({
      where: { id },
      select: {
        id: true,
        status: true,
        badgeNo: true,
        siteId: true,
        hostEmployeeId: true,
        checkInAt: true,
        hostMetAt: true,
      },
    });
    if (!visit) throw visitNotFound();
    const employeeId = await this.myEmployeeId();
    if (employeeId === null || visit.hostEmployeeId !== employeeId) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        HostMetErrorCode.NOT_YOUR_VISIT,
        'Only the host this visitor came to see can confirm the meeting.',
      );
    }
    if (!(await this.config.resolve('visit.hostConfirmsMeeting', { siteId: visit.siteId }))) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        HostMetErrorCode.HOST_MEET_DISABLED,
        'Confirming meetings is switched off for this site.',
      );
    }
    if (visit.hostMetAt) return this.summary(visit.id);
    if (visit.status !== VisitStatus.CHECKED_IN)
      throw invalidState('You can only confirm the meeting while the visitor is inside.');
    const now = new Date();
    const marked = await this.db.write(async (tx) => {
      // Optimistic: a check-out (or a second tap) between the read and this write wins.
      const { count } = await tx.visit.updateMany({
        where: { id: visit.id, status: VisitStatus.CHECKED_IN, hostMetAt: null },
        data: { hostMetAt: now, hostMetBy: principal.userId },
      });
      if (count !== 1) return false;
      await this.audit.record(tx, {
        action: 'VISIT.HOST_MET',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: visitAuditLabel(visit.badgeNo),
        meta: {
          minutesAfterCheckIn: visit.checkInAt
            ? Math.round((now.getTime() - visit.checkInAt.getTime()) / 60_000)
            : null,
        },
      });
      return true;
    });
    if (!marked) {
      // Lost the race: fine if it was another tap of the same host, a conflict if checked out.
      const current = await this.summary(visit.id);
      if (current.hostMetAt) return current;
      throw invalidState('You can only confirm the meeting while the visitor is inside.');
    }
    this.notify(visit, VisitStatus.CHECKED_IN);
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
   *             reason; nothing is written when nothing changed. A corrected ID number that is on
   *             the watchlist: audit `WATCHLIST.MATCHED` (via EDIT) and WATCHLIST_HIT routed in
   *             the same transaction. The visit itself is not ended: the visitor is already here,
   *             so the supervisor who gets the alert decides what to do.
   */
  async edit(id: string, body: EditVisit): Promise<VisitDetail> {
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      include: {
        formVersion: { select: { definition: true, version: true } },
        visitorType: { select: { code: true } },
        site: { select: { code: true } },
      },
    });
    if (!visit) throw visitNotFound();
    const context = await this.ruleContext(
      visit.visitorType.code,
      visit.site,
      visit.checkInGateId,
      body.purpose ?? visit.purpose,
    );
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
      context,
    );
    // A new ID number gets the same watchlist check as at check-in (ADR-026). Only the ID: the
    // mobile was already checked and cannot be edited here.
    const newIdHash =
      plan.data.idNumberHash && plan.data.idNumberHash !== visit.idNumberHash
        ? plan.data.idNumberHash
        : null;
    const hit = newIdHash ? await this.visitors.watchlistMatch(null, newIdHash) : null;
    const now = new Date();
    if (plan.changes.length > 0) {
      const { customData, ...columns } = plan.data;
      await this.db.write(async (tx) => {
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
        if (hit) {
          await this.audit.record(tx, {
            action: 'WATCHLIST.MATCHED',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: visitAuditLabel(visit.badgeNo),
            meta: { action: hit.action, watchlistEntryId: hit.id, via: 'EDIT' },
          });
          await this.router.dispatch(
            tx,
            'WATCHLIST_HIT',
            // Own step key: the alert of the check-in must not swallow this one as a duplicate.
            { ...ctxOf(visit), stepKey: `edit-${now.getTime()}` },
            now,
          );
        }
      });
      this.notify(visit, visit.status as VisitStatus);
      if (hit) this.sender.kick();
    }
    return this.loadDetail(visit.id);
  }

  /* -------------------------------------------------------------------- override/approval -- */

  /**
   * Admits a PENDING_APPROVAL visit without an approver's answer. Supervisors
   * (`visit.override`) may always do so; a gate user (`visit.checkin`) only once the chain has
   * ended without a decision (no open row) AND its policy's `onFinalTimeout` is GUARD_OVERRIDE.
   *
   * @param id     - Visit id.
   * @param reason - Mandatory reason (≥ 5 chars, validated by the controller).
   * @returns The checked-in visit (badge + QR).
   * @throws AppException 404 VISIT_NOT_FOUND, 409 INVALID_STATE, 403 FORBIDDEN (gate user while
   *         an approver can still answer).
   * @sideeffect Open steps CANCELLED (APPROVAL.CANCELLED), timers cancelled, audit
   *             `VISIT.OVERRIDDEN` (with the reason) and `VISIT.CHECKED_IN` (via OVERRIDE);
   *             VISITOR_ARRIVED routed.
   */
  async override(id: string, reason: string): Promise<VisitSummary> {
    const ctx = RequestContext.get();
    const principal = requirePrincipal();
    const visit = await this.db.client.visit.findFirst({
      where: { id, ...siteWhere() },
      include: { visitorType: true, site: true },
    });
    if (!visit) throw visitNotFound();
    if (visit.status !== VisitStatus.PENDING_APPROVAL)
      throw invalidState('Only a visit waiting for approval can be admitted this way.');
    const supervisor = principal.permissions.has('visit.override');
    if (!supervisor) {
      const open = await this.db.client.approval.count({
        where: { visitId: id, status: 'PENDING' },
      });
      if (open > 0) {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          ErrorCode.FORBIDDEN,
          'An approver can still answer. Ask a supervisor to admit the visitor.',
        );
      }
      // "No open rows" alone is not enough: a WAIT chain whose last step found no approver also
      // has none, and the policy author chose WAIT (a supervisor decides), not a guard override.
      // loadChain also knows the chain of a visit whose steps all had no approver (no rows).
      const chain = await this.chain.loadChain(this.db.client, visit.id, visit.siteId);
      if (chain?.onFinalTimeout !== 'GUARD_OVERRIDE') {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          ErrorCode.FORBIDDEN,
          'This approval policy does not let the gate admit the visitor. Ask a supervisor.',
        );
      }
    }
    const now = new Date();
    const flags = await this.visitFlags(
      visit.visitorType,
      visit.siteId,
      ctx.gateId ?? visit.checkInGateId,
    );
    await this.db.write(async (tx) => {
      await this.chain.lockVisit(tx, visit.id);
      const cancelled = await this.chain.closeOpen(tx, visit.id, 'CANCELLED', now);
      await this.chain.cancelTimers(tx, visit.id);
      // Before the first audit record: a check-in locks the visitor and the badge counter first
      // and the audit chain second, and the same order here avoids a deadlock with it.
      const admission = await this.admissionData(
        tx,
        visit.site,
        visit.visitorId,
        flags.maxDurationMinutes,
        now,
      );
      if (cancelled > 0) {
        await this.audit.record(tx, {
          action: 'APPROVAL.CANCELLED',
          entity: 'Visit',
          entityId: visit.id,
          entityLabel: visitAuditLabel(null),
          meta: { cause: 'OVERRIDE', rows: cancelled },
        });
      }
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
            ...(supervisor ? {} : { meta: { by: 'GATE_AFTER_TIMEOUT' } }),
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
      await this.notifyArrived(tx, visit, now);
    });
    this.notify(visit, VisitStatus.CHECKED_IN);
    this.sender.kick();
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

  /** The caller as an approver (user, employee, role, sites for role steps). */
  private async approverMe(): Promise<ApproverIdentity> {
    const principal = requirePrincipal();
    return {
      userId: principal.userId,
      employeeId: await this.myEmployeeId(),
      roleCode: principal.roleCode,
      siteIds: visibleSiteIds(),
    };
  }

  /**
   * `GET /approvals/mine`: visits with an open step the caller may decide (as host / manager,
   * by name, or by role at one of the caller's sites).
   *
   * @returns Oldest request first (no QR tokens: approvers don't print badges).
   */
  async pendingForMe(): Promise<VisitSummary[]> {
    const me = await this.approverMe();
    const mine: Prisma.ApprovalWhereInput[] = [
      { approverType: 'USER', approverUserId: me.userId },
      {
        approverType: 'ROLE',
        approverRoleCode: me.roleCode,
        ...(me.siteIds === null ? {} : { visit: { siteId: { in: [...me.siteIds] } } }),
      },
    ];
    if (me.employeeId)
      mine.push({
        approverType: { in: ['HOST', 'HOST_MANAGER'] },
        approverEmployeeId: me.employeeId,
      });
    const rows = await this.db.client.visit.findMany({
      where: {
        status: VisitStatus.PENDING_APPROVAL,
        approvals: { some: { status: 'PENDING', OR: mine } },
      },
      include: SUMMARY_INCLUDE,
      orderBy: { approvalRequestedAt: 'asc' },
      take: LIST_LIMIT,
    });
    return this.toSummaries(rows);
  }

  /**
   * An approver's decision on a pending visit. In an any-of step the first answer wins (the
   * other rows of the step become SKIPPED); in a SEQUENTIAL chain an approval opens the next step.
   *
   * @param visitId  - Visit id.
   * @param decision - APPROVE or REJECT.
   * @param remarks  - Optional note (stored on the approval row; not copied into the audit
   *                   record because it is free text that may hold personal data).
   * @returns The visit: CHECKED_IN (badge + QR), REJECTED, or still PENDING_APPROVAL (next step).
   * @throws AppException 404 VISIT_NOT_FOUND (not the caller's visit), 404 APPROVAL_NOT_YOURS
   *         (the request moved to another approver), 409 INVALID_STATE (already decided).
   * @sideeffect Audit `APPROVAL.APPROVED` + `VISIT.CHECKED_IN`, `APPROVAL.STEP_APPROVED`, or
   *             `APPROVAL.REJECTED`; timers/ladders cancelled; APPROVAL_DECIDED (+ VISITOR_ARRIVED).
   */
  async decide(
    visitId: string,
    decision: 'APPROVE' | 'REJECT',
    remarks?: string,
  ): Promise<VisitSummary> {
    const me = await this.approverMe();
    const visit = await this.db.client.visit.findFirst({
      where: { id: visitId },
      include: { visitorType: true, site: true },
    });
    if (!visit) throw visitNotFound();
    const rows = await this.db.client.approval.findMany({ where: { visitId } });
    const related =
      (me.employeeId !== null && visit.hostEmployeeId === me.employeeId) ||
      rows.some((r) => canDecideRow(r, me, visit.siteId));
    if (!related) throw visitNotFound();
    if (visit.status !== VisitStatus.PENDING_APPROVAL)
      throw invalidState('This visit has already been decided.');
    const now = new Date();
    const approved = decision === 'APPROVE';
    // The visitor waits at the gate the request was made from.
    const flags = await this.visitFlags(visit.visitorType, visit.siteId, visit.checkInGateId);
    const after = new AfterCommit();
    let status: VisitStatus = VisitStatus.PENDING_APPROVAL;
    await this.db.write(async (tx) => {
      after.clear();
      status = VisitStatus.PENDING_APPROVAL;
      await this.chain.lockVisit(tx, visitId);
      const pending = await tx.approval.findMany({
        where: { visitId, status: 'PENDING' },
        orderBy: [{ stepIndex: 'asc' }, { createdAt: 'asc' }],
      });
      const row = pending.find((r) => canDecideRow(r, me, visit.siteId));
      if (!row) {
        if (pending.length === 0) throw invalidState('This visit has already been decided.');
        throw new AppException(
          HttpStatus.NOT_FOUND,
          ApprovalErrorCode.APPROVAL_NOT_YOURS,
          'This request has moved on to another approver.',
        );
      }
      const { count } = await tx.approval.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: {
          status: approved ? 'APPROVED' : 'REJECTED',
          decidedAt: now,
          decidedByUserId: me.userId,
          remarks: remarks?.trim() || null,
        },
      });
      if (count === 0) throw invalidState('This visit has already been decided.');
      // Any-of: the other approvers of this step no longer need to answer.
      await this.chain.closeOpen(tx, visitId, 'SKIPPED', now, { stepIndex: row.stepIndex });
      await this.chain.cancelTimers(tx, visitId);
      const meta = {
        hasRemarks: !!remarks?.trim(),
        waitedSeconds: visit.approvalRequestedAt
          ? Math.round((now.getTime() - visit.approvalRequestedAt.getTime()) / 1000)
          : null,
        stepIndex: row.stepIndex,
      };
      const target = { id: visit.id, siteId: visit.siteId, hostEmployeeId: visit.hostEmployeeId };
      if (!approved) {
        await this.transition(tx, visit, VisitStatus.REJECTED, {}, [
          {
            action: 'APPROVAL.REJECTED',
            entity: 'Visit',
            entityId: visit.id,
            entityLabel: visitAuditLabel(null),
            meta,
          },
        ]);
        await this.router.dispatch(
          tx,
          'APPROVAL_DECIDED',
          { ...ctxOf(target), vars: { decision: 'Rejected' } },
          now,
        );
        status = VisitStatus.REJECTED;
        return;
      }
      const chain = await this.chain.loadChain(tx, visitId, visit.siteId);
      const next = chain
        ? afterApproval(chain.mode, row.stepIndex, chain.steps.length)
        : { kind: 'ADMIT' as const };
      if (next.kind === 'NEXT_STEP' && chain) {
        await this.audit.record(tx, {
          action: 'APPROVAL.STEP_APPROVED',
          entity: 'Visit',
          entityId: visit.id,
          entityLabel: visitAuditLabel(null),
          meta: { ...meta, nextStep: next.stepIndex },
        });
        status = await this.continueChain(
          tx,
          { ...target, badgeNo: null },
          chain,
          next.stepIndex,
          now,
          after,
        );
        return;
      }
      const admission = await this.admissionData(
        tx,
        visit.site,
        visit.visitorId,
        flags.maxDurationMinutes,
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
      await this.router.dispatch(
        tx,
        'APPROVAL_DECIDED',
        { ...ctxOf(target), vars: { decision: 'Approved' } },
        now,
      );
      await this.notifyArrived(tx, target, now);
      status = VisitStatus.CHECKED_IN;
    });
    after.run();
    this.notify(visit, status);
    this.sender.kick();
    return this.summary(visit.id);
  }

  /**
   * Opens `stepIndex`, skipping steps nobody can be asked for; after the last one the final
   * action applies.
   *
   * @returns The visit status afterwards.
   */
  private async continueChain(
    tx: Tx,
    visit: ChainVisit,
    chain: Chain,
    stepIndex: number,
    now: Date,
    after: AfterCommit,
  ): Promise<VisitStatus> {
    let i = stepIndex;
    for (;;) {
      const { opened } = await this.chain.openStep(tx, visit, chain, i, now, after);
      if (opened) return VisitStatus.PENDING_APPROVAL;
      const next = afterSkip(i, chain.steps.length, chain.onFinalTimeout);
      if (next.kind === 'FINAL')
        return this.applyFinal(tx, visit, chain, next.action, i, now, 'NO_APPROVER');
      i = next.stepIndex;
    }
  }

  /**
   * The chain ended without a decision (last step timed out, or nobody could be asked).
   *
   * @returns The visit status afterwards.
   */
  private async applyFinal(
    tx: Tx,
    visit: ChainVisit,
    chain: Chain,
    action: Chain['onFinalTimeout'],
    stepIndex: number,
    now: Date,
    cause: 'TIMEOUT' | 'NO_APPROVER',
  ): Promise<VisitStatus> {
    const label = visitAuditLabel(null);
    const ref = ctxOf(visit);
    const meta = { stepIndex, onFinalTimeout: action, cause, policyId: chain.policy?.id ?? null };
    if (action === 'WAIT' || action === 'GUARD_OVERRIDE') {
      // WAIT keeps the last step open (an approver may still answer); GUARD_OVERRIDE closes it
      // so a gate user may admit (override route).
      if (action === 'GUARD_OVERRIDE') await this.chain.closeOpen(tx, visit.id, 'TIMED_OUT', now);
      await this.audit.record(tx, {
        action: 'APPROVAL.TIMED_OUT',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: label,
        meta,
      });
      await this.router.dispatch(
        tx,
        'APPROVAL_TIMEOUT',
        { ...ref, stepKey: `final${stepIndex}` },
        now,
      );
      return VisitStatus.PENDING_APPROVAL;
    }
    await this.chain.closeOpen(tx, visit.id, 'TIMED_OUT', now);
    await this.chain.cancelTimers(tx, visit.id);
    const row = await tx.visit.findFirst({
      where: { id: visit.id },
      include: { visitorType: true, site: true },
    });
    if (!row) throw visitNotFound();
    if (action === 'AUTO_REJECT') {
      await this.transition(tx, row, VisitStatus.REJECTED, {}, [
        {
          action: 'APPROVAL.AUTO_REJECTED',
          entity: 'Visit',
          entityId: visit.id,
          entityLabel: label,
          meta,
        },
      ]);
      await this.router.dispatch(
        tx,
        'APPROVAL_DECIDED',
        { ...ref, vars: { decision: 'Rejected (no answer)' } },
        now,
      );
      return VisitStatus.REJECTED;
    }
    const flags = await this.visitFlags(row.visitorType, row.siteId, row.checkInGateId);
    const admission = await this.admissionData(
      tx,
      row.site,
      row.visitorId,
      flags.maxDurationMinutes,
      now,
    );
    const admitted = visitAuditLabel(admission.badgeNo);
    await this.transition(tx, row, VisitStatus.CHECKED_IN, admission, [
      {
        action: 'APPROVAL.AUTO_APPROVED',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: admitted,
        meta,
      },
      {
        action: 'VISIT.CHECKED_IN',
        entity: 'Visit',
        entityId: visit.id,
        entityLabel: admitted,
        meta: { via: 'AUTO_APPROVE', badgeNo: admission.badgeNo },
      },
    ]);
    await this.router.dispatch(
      tx,
      'APPROVAL_DECIDED',
      { ...ref, vars: { decision: 'Approved (no answer)' } },
      now,
    );
    await this.notifyArrived(tx, row, now);
    return VisitStatus.CHECKED_IN;
  }

  /**
   * APPROVAL_TIMEOUT task: the step's time ran out. ESCALATION moves to the next step; the last
   * step (or any SEQUENTIAL step) applies the policy's final action. A step already decided or
   * escalated is ignored (the task is idempotent).
   *
   * @param task - Payload `{ visitId, stepIndex }`.
   * @param now  - Tick time.
   * @returns Outcome for the task row (codes only).
   */
  private async onApprovalTimeout(task: ClaimedTask, now: Date): Promise<Record<string, unknown>> {
    const visitId = typeof task.payload.visitId === 'string' ? task.payload.visitId : '';
    const stepIndex = Number(task.payload.stepIndex ?? 0);
    const after = new AfterCommit();
    let result: Record<string, unknown> = { skipped: 'NOT_PENDING' };
    let notifyTarget: {
      id: string;
      siteId: string;
      hostEmployeeId: string;
      status: VisitStatus;
    } | null = null;
    await this.db.write(async (tx) => {
      after.clear();
      result = { skipped: 'NOT_PENDING' };
      notifyTarget = null;
      await this.chain.lockVisit(tx, visitId);
      const visit = await tx.visit.findFirst({
        where: { id: visitId },
        select: { id: true, status: true, siteId: true, hostEmployeeId: true, badgeNo: true },
      });
      if (!visit || visit.status !== VisitStatus.PENDING_APPROVAL) return;
      const open = await tx.approval.count({ where: { visitId, status: 'PENDING', stepIndex } });
      if (open === 0) return;
      const chain = await this.chain.loadChain(tx, visitId, visit.siteId);
      if (!chain) return;
      const cv: ChainVisit = {
        id: visit.id,
        siteId: visit.siteId,
        hostEmployeeId: visit.hostEmployeeId,
        badgeNo: visit.badgeNo,
      };
      const out = afterTimeout(chain.mode, stepIndex, chain.steps.length, chain.onFinalTimeout);
      let status: VisitStatus;
      if (out.kind === 'NEXT_STEP') {
        await this.chain.closeOpen(tx, visitId, 'TIMED_OUT', now, { stepIndex });
        await this.chain.cancelTimers(tx, visitId);
        const label = visitAuditLabel(null);
        await this.audit.record(tx, {
          action: 'APPROVAL.TIMED_OUT',
          entity: 'Visit',
          entityId: visitId,
          entityLabel: label,
          meta: { stepIndex },
        });
        await this.audit.record(tx, {
          action: 'APPROVAL.ESCALATED',
          entity: 'Visit',
          entityId: visitId,
          entityLabel: label,
          meta: { fromStep: stepIndex, toStep: out.stepIndex, reason: 'TIMEOUT' },
        });
        status = await this.continueChain(tx, cv, chain, out.stepIndex, now, after);
        result = { escalatedTo: out.stepIndex, status };
      } else {
        status = await this.applyFinal(tx, cv, chain, out.action, stepIndex, now, 'TIMEOUT');
        result = { final: out.action, status };
      }
      notifyTarget = { ...visit, status };
    });
    after.run();
    const target = notifyTarget as {
      id: string;
      siteId: string;
      hostEmployeeId: string;
      status: VisitStatus;
    } | null;
    if (target) this.notify(target, target.status);
    return result;
  }

  /**
   * PENDING_EXPIRY (every 5 minutes): requests nobody answered by the end of the site's day
   * become EXPIRED, so yesterday's visitors do not stay on the gate's waiting list for ever.
   * A request made shortly before midnight still gets 60 minutes. Idempotent:
   * each visit is locked and re-checked in its own transaction, so a decision taken at the same
   * moment wins or gets 409 INVALID_STATE, and a second run changes nothing.
   *
   * @param now - Tick time.
   * @returns `{ expired }`, plus `failed` when a visit could not be closed (counts only).
   * @sideeffect Open approval rows CANCELLED, timers and ladders cancelled, audit
   *             `VISIT.PENDING_EXPIRED` (SYSTEM actor) per visit; SSE `visit.updated` to the gate,
   *             the host and the approvers after the commit. Nobody is notified.
   */
  async expirePending(now: Date): Promise<Record<string, unknown>> {
    const sites = await this.db.client.site.findMany({ select: { id: true, timezone: true } });
    let expired = 0;
    let failed = 0;
    for (const site of sites) {
      if (!(await this.config.resolve('visit.expirePendingAtDayEnd', { siteId: site.id }))) continue;
      const before = pendingExpiryCutoff(now, site.timezone);
      let cursor: string | undefined;
      // Paging by id: a visit that cannot be closed is passed over instead of being read again
      // and again, so it never holds up the ones after it.
      for (let seen = 0; seen < EXPIRE_MAX_PER_SITE; seen += EXPIRE_BATCH) {
        const page = await this.db.client.visit.findMany({
          where: {
            siteId: site.id,
            status: VisitStatus.PENDING_APPROVAL,
            approvalRequestedAt: { lt: before },
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          select: { id: true, siteId: true, hostEmployeeId: true },
          orderBy: { id: 'asc' },
          take: EXPIRE_BATCH,
        });
        for (const visit of page) {
          try {
            if (await this.expireOne(visit, before, now)) expired += 1;
          } catch (err) {
            failed += 1;
            this.logger.warn(`Could not expire visit ${visit.id}: ${(err as Error).name}`);
          }
        }
        cursor = page.at(-1)?.id;
        if (page.length < EXPIRE_BATCH) break;
      }
    }
    return { expired, ...(failed > 0 ? { failed } : {}) };
  }

  /**
   * Expires one waiting visit.
   *
   * @returns false when it was decided or closed in the meantime.
   */
  private async expireOne(
    visit: { id: string; siteId: string; hostEmployeeId: string },
    before: Date,
    now: Date,
  ): Promise<boolean> {
    let approvers: { employeeIds: string[]; userIds: string[] } | null = null;
    await this.db.write(async (tx) => {
      approvers = null;
      await this.chain.lockVisit(tx, visit.id);
      const row = await tx.visit.findFirst({
        where: { id: visit.id, status: VisitStatus.PENDING_APPROVAL },
        select: { id: true, status: true, approvalRequestedAt: true },
      });
      if (!row?.approvalRequestedAt || row.approvalRequestedAt >= before) return;
      const asked = await this.chain.openApprovers(tx, visit);
      const cancelled = await this.chain.closeOpen(tx, visit.id, 'CANCELLED', now);
      await this.chain.cancelTimers(tx, visit.id);
      await this.transition(tx, row, VisitStatus.EXPIRED, {}, [
        {
          action: 'VISIT.PENDING_EXPIRED',
          entity: 'Visit',
          entityId: visit.id,
          entityLabel: visitAuditLabel(null),
          meta: {
            requestedAt: row.approvalRequestedAt.toISOString(),
            waitedMinutes: Math.floor((now.getTime() - row.approvalRequestedAt.getTime()) / 60_000),
            approvalsCancelled: cancelled,
          },
        },
      ]);
      approvers = asked;
    });
    const asked = approvers as { employeeIds: string[]; userIds: string[] } | null;
    if (!asked) return false;
    this.notify(visit, VisitStatus.EXPIRED, asked);
    return true;
  }

  /**
   * `GET /approvals/visit/:visitId`: the chain of one visit, for its approvers and for users
   * who can view the visit (gate countdown, "who is it waiting for").
   *
   * @param visitId - Visit id.
   * @returns Policy, steps and whether a gate user may admit now.
   * @throws 404 VISIT_NOT_FOUND when the caller may not see the visit.
   */
  async chainView(visitId: string): Promise<ApprovalChain> {
    const principal = requirePrincipal();
    const me = await this.approverMe();
    const visit = await this.db.client.visit.findFirst({
      where: { id: visitId },
      select: { id: true, status: true, siteId: true, hostEmployeeId: true },
    });
    if (!visit) throw visitNotFound();
    const rows = await this.db.client.approval.findMany({
      where: { visitId },
      orderBy: [{ stepIndex: 'asc' }, { createdAt: 'asc' }],
      include: { approver: { select: { name: true } }, approverUser: { select: { name: true } } },
    });
    const sites = principal.permissions.has('visit.view') ? visibleSiteIds() : [];
    const canView =
      principal.permissions.has('visit.view') && (sites === null || sites.includes(visit.siteId));
    const related =
      (me.employeeId !== null && visit.hostEmployeeId === me.employeeId) ||
      rows.some((r) => canDecideRow(r, me, visit.siteId));
    if (!canView && !related) throw visitNotFound();
    const chain = await this.chain.loadChain(this.db.client, visitId, visit.siteId);
    const pending = visit.status === VisitStatus.PENDING_APPROVAL;
    const steps: ApprovalChainStep[] = rows.map((r) => ({
      id: r.id,
      stepIndex: r.stepIndex,
      approverType: r.approverType as ApprovalChainStep['approverType'],
      approverLabel:
        r.approver?.name ??
        r.approverUser?.name ??
        (r.approverRoleCode ? `Role ${r.approverRoleCode}` : r.approverType),
      status: r.status as ApprovalChainStep['status'],
      dueAt: r.dueAt?.toISOString() ?? null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      canDecide:
        pending &&
        r.status === 'PENDING' &&
        principal.permissions.has('approval.decide') &&
        canDecideRow(r, me, visit.siteId),
    }));
    return {
      visitId,
      policy: chain?.policy ? { ...chain.policy, mode: chain.mode } : null,
      onFinalTimeout: chain?.onFinalTimeout ?? 'WAIT',
      // Same test as override() for a caller without visit.override.
      guardMayAdmit:
        pending &&
        chain?.onFinalTimeout === 'GUARD_OVERRIDE' &&
        // No rows at all = no step had anybody to ask, which is just as final.
        rows.every((r) => r.status !== 'PENDING'),
      steps,
    };
  }

  /* -------------------------------------------------------------------------------- lists -- */

  /**
   * `GET /visits/mine`: one page of all visits the signed-in host received, newest first
   * (ADR-062). Not site-scoped: a host sees every visit they host.
   *
   * @param query - `q` (name or mobile), `status`, `from`/`to` (local dates), `cursor` (last visit
   *                id of the previous page) and `limit`.
   * @returns The page; empty when the user is not an employee or the cursor is not their visit.
   */
  async mineAsHost(query: HostVisitQuery): Promise<HostVisitPage> {
    const employeeId = await this.myEmployeeId();
    if (!employeeId) return { items: [], nextCursor: null };
    // Ids alone don't give the order: an invited visit gets a new createdAt on arrival (ADR-038).
    // So continue after the cursor's (createdAt, id); the id breaks ties of the same millisecond.
    const after = query.cursor
      ? await this.db.client.visit.findFirst({
          where: { id: query.cursor, hostEmployeeId: employeeId },
          select: { id: true, createdAt: true },
        })
      : null;
    if (query.cursor && !after) return { items: [], nextCursor: null };
    const rows = await this.db.client.visit.findMany({
      where: {
        hostEmployeeId: employeeId,
        // Invited people not yet at the gate are on the host's invite screen instead.
        status: {
          notIn: PRE_ARRIVAL_STATUSES,
          ...(query.status ? { equals: query.status } : {}),
        },
        AND: await this.hostVisitFilter(query),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      include: SUMMARY_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1, // one extra row tells whether an older page exists
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.toSummaries(page),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** The search text and date range of `GET /visits/mine` as conditions. */
  private async hostVisitFilter(query: HostVisitQuery): Promise<Prisma.VisitWhereInput[]> {
    const and: Prisma.VisitWhereInput[] = [];
    if (query.from || query.to) {
      const tz = await this.timezone();
      and.push({
        createdAt: {
          ...(query.from ? { gte: startOfLocalDay(query.from, tz) } : {}),
          ...(query.to ? { lt: startOfLocalDay(addDays(query.to, 1), tz) } : {}),
        },
      });
    }
    if (query.q) {
      // Numbers are stored as 10 digits: "+91 98200 11002" must find 9820011002.
      const digits = /^[+\d\s()-]+$/.test(query.q) ? query.q.replace(/\D/g, '') : '';
      const number = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
      and.push({
        OR: [
          { visitor: { fullName: { contains: query.q, mode: 'insensitive' as const } } },
          ...(number ? [{ visitor: { mobile: { contains: number } } }] : []),
        ],
      });
    }
    return and;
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
        // Invited / cancelled / no-show people never reached the gate: listed only on request.
        status: query.status ?? { notIn: PRE_ARRIVAL_STATUSES },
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
   * @sideeffect Queues `DATA_ACCESS.VISIT_VIEWED` (at most once per user and visit per 10 min).
   */
  async detail(id: string): Promise<VisitDetail> {
    const detail = await this.loadDetail(id);
    // One record per person and visit per 10 minutes: the guard's status page polls this every
    // few seconds while a visit waits for approval, which wrote dozens of identical rows.
    this.audit.recordAccess(
      {
        action: 'DATA_ACCESS.VISIT_VIEWED',
        entity: 'Visit',
        entityId: detail.id,
        entityLabel: visitAuditLabel(detail.badgeNo),
      },
      { dedupeMs: ACCESS_DEDUPE_MS },
    );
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
          orderBy: [{ stepIndex: 'asc' }, { createdAt: 'asc' }],
          include: {
            approver: { select: { name: true } },
            approverUser: { select: { name: true } },
          },
        },
      },
    });
    if (!row) throw visitNotFound();
    const [summary] = await this.toSummaries([row]);
    if (!summary) throw visitNotFound();
    const atGate = requirePrincipal().permissions.has('visit.checkin');
    return {
      ...summary,
      customData: (row.customData ?? {}) as Record<string, unknown>,
      formDefinition: row.formVersion.definition as unknown as FormDefinition,
      approvals: row.approvals.map((a) => ({
        decision: a.status as VisitDetail['approvals'][number]['decision'],
        approverName:
          a.approver?.name ??
          a.approverUser?.name ??
          (a.approverRoleCode ? `Role ${a.approverRoleCode}` : null),
        decidedAt: a.decidedAt?.toISOString() ?? null,
        remarks: a.remarks,
        stepIndex: a.stepIndex,
        approverType: a.approverType,
        dueAt: a.dueAt?.toISOString() ?? null,
      })),
      checkoutUndoUntil: await this.undoUntil(row),
      overrideReason: row.overrideReason,
      // Full number only for gate users (the "Call host" button); lists keep it masked.
      hostPhone: atGate ? row.host.phone : null,
      // What the pass prints (ADR-072). Only while there is a pass: the full number of a past
      // visitor must not reach a guard's device.
      ...(atGate && row.status === VisitStatus.CHECKED_IN
        ? {
            passMobile: passMobileText(
              row.visitor.mobile,
              await this.config.resolve('badge.mobileDisplay', { siteId: row.siteId }),
            ),
          }
        : {}),
    };
  }

  /* ------------------------------------------------------------------------------ helpers -- */

  /** The undo deadline of a checked-out visit, if still open (detail screen button). */
  private async undoUntil(row: {
    status: string;
    checkOutAt: Date | null;
    siteId: string;
    checkOutGateId: string | null;
  }): Promise<string | null> {
    if (row.status !== VisitStatus.CHECKED_OUT) return null;
    const seconds = await this.config.resolve('visit.checkoutUndoSeconds', {
      siteId: row.siteId,
      gateId: row.checkOutGateId,
    });
    const until = checkoutUndoWindow(row, seconds);
    return until && until.getTime() > Date.now() ? until.toISOString() : null;
  }

  /**
   * Loads one visit as a summary (after a write).
   *
   * @param id - Visit id (already access-checked by the caller).
   * @returns The summary.
   */
  async summary(id: string): Promise<VisitSummary> {
    const row = await this.db.client.visit.findFirst({ where: { id }, include: SUMMARY_INCLUDE });
    if (!row) throw visitNotFound();
    const [summary] = await this.toSummaries([row]);
    if (!summary) throw visitNotFound();
    return summary;
  }

  private async toSummaries(rows: SummaryRow[]): Promise<VisitSummary[]> {
    const principal = requirePrincipal();
    const includeQr = principal.permissions.has('visit.checkin');
    const includeMobile = principal.permissions.has('visitor.mobile_view');
    const now = new Date();
    // One (cached) resolve per site in the page, not per row.
    const grace = new Map<string, number>();
    const hostMet = new Map<string, boolean>();
    for (const siteId of new Set(rows.map((r) => r.siteId))) {
      grace.set(siteId, await this.config.resolve('visit.overstayGraceMinutes', { siteId }));
      hostMet.set(siteId, await this.config.resolve('visit.hostConfirmsMeeting', { siteId }));
    }
    return rows.map((r) =>
      toVisitSummary(
        r,
        includeQr,
        now,
        grace.get(r.siteId) ?? 0,
        includeMobile,
        hostMet.get(r.siteId) ?? false,
      ),
    );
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

/** Router context of a visit event. */
function ctxOf(visit: { id: string; siteId: string; hostEmployeeId: string }): {
  visitId: string;
  siteId: string;
  hostEmployeeId: string;
} {
  return { visitId: visit.id, siteId: visit.siteId, hostEmployeeId: visit.hostEmployeeId };
}
