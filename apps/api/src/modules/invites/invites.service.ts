/**
 * @file invites.service.ts
 * @module invites
 *
 * Pre-registration (Phase 2 Step 8, ADR-038; contract `packages/shared/src/contracts/invites.ts`).
 *
 *   create / update / cancel / cancelVisitor   the host's (or an admin's) invite screen
 *   listMine / listAll / get                   invite lists and detail
 *   dayPdf                                     the host's invites of one day as a PDF to share (ADR-055)
 *   expected                                   the guard's "Expected today" list (GET /visits/expected)
 *   waitingForMobile                           invites matching a number typed at check-in (ADR-056)
 *   arrivalContext                             checks an arrival for VisitsService.create
 *   expire                                     INVITE_EXPIRY job: no-shows, invites closed
 *
 * Model: one `invites` row + ONE `visits` row per person with status INVITED and `invite_id`.
 * At arrival VisitsService turns that row into the normal check-in, so photo, watchlist, badge,
 * approvals and the audit trail are exactly a walk-in's (no second check-in code path).
 *
 * Rules enforced here:
 *   - Access: `invite.create` users see and change invites they host or created; `invite.manage`
 *     users every invite of the tenant. Anything else answers 404 (no existence leak).
 *   - Config (resolved at the invite's site): `invite.enabled`, `invite.maxDaysAhead`,
 *     `invite.maxVisitorsPerInvite`, `invite.arrivalEarlyMinutes|LateMinutes`, `invite.autoApprove`.
 *   - Every write is audited in its transaction; `changes`/`meta` hold ids, times and counts
 *     only: names, mobiles, e-mails, purpose and note are personal/free text ("[changed]").
 *   - After commit an SSE `invite.updated { inviteId, siteId }` is sent (ids only).
 *   - Mobiles in responses (invites and the guard's expected list) are masked unless the caller
 *     holds `visitor.mobile_view` (ADR-053); the arrival check-in reads the stored number itself
 *     ({@link InviteArrival.inviteeMobile}).
 *   - Visitor rows: each person is linked to a visitor at creation (the visit row needs one). The
 *     visitor is found by mobile, else created with a MOBILE identifier and visit_count 0; the
 *     arrival re-resolves the visitor with the tenant's identifier setting, exactly like a walk-in.
 */
import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  type CancelInvite,
  type CreateInvite,
  ErrorCode,
  type ExpectedVisit,
  type ExpectedVisitList,
  type ExpectedVisitQuery,
  INVITE_MAX_VISITORS,
  type Invite,
  type InviteDayPdfQuery,
  InviteErrorCode,
  type InviteListQuery,
  type InviteStatus,
  type InviteVisitorInput,
  LookupErrorCode,
  type UpdateInvite,
  VisitStatus,
  arrivalWindow,
  canArriveIn,
  inviteVisitorState,
  isAllDayWindow,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal, siteWhere, visibleSiteIds } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { maskMobile } from '../../common/privacy/pii.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { DEFAULT_TIMEZONE, addDays, localDate, startOfLocalDay } from '../../common/time/zoned.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { EventsHub } from '../events/events-hub.service.js';
import { SchedulerService } from '../scheduler/scheduler.service.js';
import { visitAuditLabel } from '../visits/visit-label.js';
import { assertTransition } from '../visits/visit-state.js';
import {
  checkInviteTiming,
  inviteAuditLabel,
  inviteChanges,
  isInvitePastGrace,
} from './invite-rules.js';
import { buildInviteDayPdf, inviteDayRows } from './invite-day-pdf.js';
import { type InviteRefresh, lockInvite, refreshInviteStatus } from './invite-status.js';

/** Relations needed to build the `Invite` contract. */
const INVITE_INCLUDE = {
  site: { select: { id: true, name: true, timezone: true } },
  gate: { select: { id: true, name: true } },
  visitorType: { select: { id: true, code: true, name: true, color: true } },
  host: { select: { id: true, name: true, department: true } },
  createdByUser: { select: { id: true, name: true } },
  visits: {
    select: {
      id: true,
      status: true,
      inviteeName: true,
      inviteeMobile: true,
      inviteeCompany: true,
      inviteeEmail: true,
      badgeNo: true,
      checkInAt: true,
      checkOutAt: true,
    },
    orderBy: [{ inviteeName: 'asc' }, { id: 'asc' }],
  },
} as const satisfies Prisma.InviteInclude;

type InviteRow = Prisma.InviteGetPayload<{ include: typeof INVITE_INCLUDE }>;

/** Relations of an expected-list row. */
const EXPECTED_INCLUDE = {
  visitorType: { select: { id: true, code: true, name: true, color: true } },
  host: { select: { id: true, name: true, department: true } },
  invite: {
    select: {
      id: true,
      status: true,
      expectedFrom: true,
      expectedTo: true,
      purpose: true,
      purposeItemId: true,
      note: true,
      gate: { select: { id: true, name: true } },
    },
  },
} as const satisfies Prisma.VisitInclude;

/** Max rows of the invite lists. */
const LIST_LIMIT = 200;
/** Max rows of the guard's expected list (a busy site's day still fits). */
const EXPECTED_LIMIT = 500;
/** Longest list range (`from`..`to`). */
const MAX_LIST_DAYS = 92;
/** Invites the no-show job closes per run (the rest waits for the next 5-minute run). */
const EXPIRE_PER_RUN = 500;

/** What VisitsService needs to turn an invited visit into the check-in. */
export interface InviteArrival {
  visitId: string;
  inviteId: string;
  /** `invite.autoApprove` at the site: skip the host's approval. */
  autoApprove: boolean;
  /**
   * The number the host entered (null once anonymised). The check-in uses it when the guard sends
   * no `mobile`: the guard only ever sees it masked (ADR-053).
   */
  inviteeMobile: string | null;
}

/**
 * The mobile fields of an invited person: `mobileMasked` always, the full `mobile` only for
 * `visitor.mobile_view` holders (ADR-049, ADR-053). '' / absent once anonymised.
 */
function inviteeMobile(
  stored: string | null,
  full: boolean,
): { mobileMasked: string; mobile?: string } {
  return {
    mobileMasked: maskMobile(stored) ?? '',
    ...(full && stored ? { mobile: stored } : {}),
  };
}

function notFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    InviteErrorCode.INVITE_NOT_FOUND,
    'Invite not found.',
  );
}

function notActive(message = 'This invite is no longer open.'): AppException {
  return new AppException(HttpStatus.CONFLICT, InviteErrorCode.INVITE_NOT_ACTIVE, message);
}

function visitorNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    InviteErrorCode.INVITE_VISITOR_NOT_FOUND,
    'This person is not on the invite. Refresh the list.',
  );
}

function mismatch(field: string, message: string): AppException {
  return new AppException(HttpStatus.CONFLICT, InviteErrorCode.INVITE_MISMATCH, message, { field });
}

/** Invites: CRUD, guard list, arrival checks and the no-show job. */
@Injectable()
export class InvitesService implements OnModuleInit {
  /**
   * @param db        - Tenant-scoped Prisma client.
   * @param audit     - Audit writer.
   * @param config    - Config Core resolver (invite.* keys).
   * @param events    - SSE hub (after-commit `invite.updated`).
   * @param scheduler - INVITE_EXPIRY handler registration.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly events: EventsHub,
    private readonly scheduler: SchedulerService,
  ) {}

  /** Registers the no-show job. */
  onModuleInit(): void {
    this.scheduler.register('INVITE_EXPIRY', (_task, now) => this.expire(now));
  }

  /* ---------------------------------------------------------------------------- helpers -- */

  /** The caller's employee id (the "me" of `invite.create`), or null. */
  private async myEmployeeId(): Promise<string | null> {
    const principal = requirePrincipal();
    const me = await this.db.client.user.findFirst({
      where: { id: principal.userId },
      select: { employeeId: true },
    });
    return me?.employeeId ?? null;
  }

  /** Whether the caller manages every invite. */
  private canManage(): boolean {
    return requirePrincipal().permissions.has('invite.manage');
  }

  /** Prisma filter: invites the caller hosts or created (no filter with invite.manage). */
  private async ownWhere(): Promise<Prisma.InviteWhereInput> {
    if (this.canManage()) return {};
    const principal = requirePrincipal();
    const employeeId = await this.myEmployeeId();
    return {
      OR: [
        { createdBy: principal.userId },
        ...(employeeId ? [{ hostEmployeeId: employeeId }] : []),
      ],
    };
  }

  /** After commit: `invite.updated` (ids only). */
  private notify(invite: { inviteId: string; siteId: string; hostEmployeeId: string }): void {
    this.events.inviteUpdated(RequestContext.requireTenantId(), invite);
  }

  /**
   * An invite the caller may see (own, or any with invite.manage).
   *
   * @throws AppException 404 INVITE_NOT_FOUND.
   */
  private async loadVisible(id: string): Promise<InviteRow> {
    const row = await this.db.client.invite.findFirst({
      where: { id, ...(await this.ownWhere()) },
      include: INVITE_INCLUDE,
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * Maps a row to the contract. The person's mobile is masked unless the caller holds
   * `visitor.mobile_view` (ADR-053: the server masks, never the client).
   */
  private toInvite(row: InviteRow, editable: boolean): Invite {
    const fullMobile = requirePrincipal().permissions.has('visitor.mobile_view');
    const visitors = row.visits.map((v) => ({
      visitId: v.id,
      // An anonymised visit has no invitee data left (retention); show it as removed.
      name: v.inviteeName ?? '',
      ...inviteeMobile(v.inviteeMobile, fullMobile),
      company: v.inviteeCompany,
      email: v.inviteeEmail,
      state: inviteVisitorState(v.status),
      visitStatus: v.status,
      badgeNo: v.badgeNo,
      checkInAt: v.checkInAt?.toISOString() ?? null,
      checkOutAt: v.checkOutAt?.toISOString() ?? null,
    }));
    const count = (s: string): number => visitors.filter((v) => v.state === s).length;
    return {
      id: row.id,
      status: row.status as InviteStatus,
      site: row.site,
      gate: row.gate,
      visitorType: row.visitorType,
      host: row.host,
      createdBy: row.createdByUser,
      expectedFrom: row.expectedFrom.toISOString(),
      expectedTo: row.expectedTo.toISOString(),
      purpose: row.purpose,
      purposeItemId: row.purposeItemId,
      note: row.note,
      cancelReason: row.cancelReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      counts: {
        total: visitors.length,
        invited: count('INVITED'),
        arrived: count('ARRIVED'),
        cancelled: count('CANCELLED'),
        noShow: count('NO_SHOW'),
      },
      visitors,
      canEdit: editable && row.status === 'ACTIVE',
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * Validates a gate for an invite site.
   *
   * @throws AppException 404 INVITE_GATE_NOT_FOUND.
   */
  private async checkGate(gateId: string | undefined, siteId: string): Promise<string | null> {
    if (!gateId) return null;
    const gate = await this.db.client.gate.findFirst({
      where: { id: gateId, siteId, isActive: true },
      select: { id: true },
    });
    if (!gate) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_GATE_NOT_FOUND,
        'This gate is not available at the chosen site.',
      );
    }
    return gate.id;
  }

  /**
   * Validates a PURPOSE lookup item (same rule as the check-in).
   *
   * @throws AppException 400 PURPOSE_NOT_FOUND.
   */
  private async checkPurposeItem(id: string | undefined): Promise<string | null> {
    if (!id) return null;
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
   * Window checks that need the clock and the site's `invite.maxDaysAhead`.
   *
   * @throws AppException 400 INVITE_WINDOW_INVALID / INVITE_TOO_FAR_AHEAD.
   */
  private async checkTiming(
    site: { id: string; timezone: string },
    window: { expectedFrom: Date; expectedTo: Date },
    now: Date,
    startChanged: boolean,
  ): Promise<void> {
    const maxDaysAhead = await this.config.resolve('invite.maxDaysAhead', { siteId: site.id });
    // "Any time that day" is judged in the site's zone (ADR-057).
    const allDay = isAllDayWindow(window.expectedFrom, window.expectedTo, site.timezone);
    const problem = checkInviteTiming(window, now, maxDaysAhead, startChanged, allDay);
    if (problem) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        problem.code,
        problem.message,
        problem.details,
      );
    }
  }

  /**
   * The host of a new invite.
   *
   * @throws AppException 403 FORBIDDEN (another host without invite.manage),
   *         400 INVITE_HOST_REQUIRED, 404 INVITE_HOST_NOT_FOUND.
   */
  private async resolveHost(requested: string | undefined): Promise<string> {
    const me = await this.myEmployeeId();
    if (requested && requested !== me && !this.canManage()) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.FORBIDDEN,
        'You can only invite visitors for yourself.',
      );
    }
    const hostId = requested ?? me;
    if (!hostId) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        InviteErrorCode.INVITE_HOST_REQUIRED,
        'Choose the employee the visitors will meet.',
      );
    }
    const host = await this.db.client.employee.findFirst({
      where: { id: hostId, isActive: true },
      select: { id: true },
    });
    if (!host) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_HOST_NOT_FOUND,
        'The selected host is not available. Choose another host.',
      );
    }
    return host.id;
  }

  /**
   * The visitor row an invited person's visit points at (the visit needs one). Matched by the
   * MOBILE identifier, else (tenant identifies visitors otherwise) by contact mobile, else a new
   * visitor with a MOBILE identifier and no visits counted. An existing visitor is not changed:
   * the host's spelling stays on the visit (`invitee_name`) until the guard confirms it.
   *
   * @returns The visitor id.
   */
  private async inviteVisitor(
    tx: TenantTx,
    identifierType: string,
    person: InviteVisitorInput,
  ): Promise<string> {
    const byIdentifier = await tx.visitor.findFirst({
      where: { identifierType: 'MOBILE', identifierValue: person.mobile },
      select: { id: true },
    });
    if (byIdentifier) return byIdentifier.id;
    if (identifierType !== 'MOBILE') {
      const byMobile = await tx.visitor.findFirst({
        where: { mobile: person.mobile, anonymisedAt: null },
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });
      if (byMobile) return byMobile.id;
    }
    const id = uuidv7();
    // skipDuplicates: another invite or a check-in may be saving the same new person right now.
    const { count } = await tx.visitor.createMany({
      data: [
        {
          id,
          tenantId: RequestContext.requireTenantId(),
          mobile: person.mobile,
          identifierType: 'MOBILE',
          identifierValue: person.mobile,
          identifierDisplay: person.mobile,
          fullName: person.name,
          visitCount: 0,
          profile: {},
        },
      ],
      skipDuplicates: true,
    });
    if (count === 1) return id;
    const saved = await tx.visitor.findFirstOrThrow({
      where: { identifierType: 'MOBILE', identifierValue: person.mobile },
      select: { id: true },
    });
    return saved.id;
  }

  /* ----------------------------------------------------------------------------- writes -- */

  /**
   * `POST /invites`: creates the invite and one INVITED visit per person.
   *
   * @param body - Validated request.
   * @returns The invite.
   * @throws AppException 404 INVITE_SITE_NOT_FOUND / INVITE_GATE_NOT_FOUND /
   *         INVITE_VISITOR_TYPE_NOT_FOUND / INVITE_HOST_NOT_FOUND, 403 INVITES_DISABLED / FORBIDDEN,
   *         400 INVITE_HOST_REQUIRED / INVITE_WINDOW_INVALID / INVITE_TOO_FAR_AHEAD /
   *         INVITE_TOO_MANY_VISITORS / PURPOSE_NOT_FOUND.
   * @sideeffect Visitor rows for new mobiles; audit `INVITE.CREATED`; SSE `invite.updated`.
   */
  async create(body: CreateInvite): Promise<Invite> {
    const principal = requirePrincipal();
    const tenantId = RequestContext.requireTenantId();
    const manage = this.canManage();
    const site = await this.db.client.site.findFirst({
      where: { id: body.siteId, isActive: true },
      select: { id: true, timezone: true },
    });
    // A host invites to their own sites; invite.manage to any active site.
    if (!site || (!manage && !principal.siteIds.includes(site.id))) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_SITE_NOT_FOUND,
        'This site is not available. Choose another site.',
      );
    }
    if (!(await this.config.resolve('invite.enabled', { siteId: site.id }))) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        InviteErrorCode.INVITES_DISABLED,
        'Inviting visitors is switched off for this site.',
      );
    }
    const gateId = await this.checkGate(body.gateId, site.id);
    const type = await this.db.client.visitorType.findFirst({
      where: { id: body.visitorTypeId, isActive: true },
      select: { id: true, code: true, publishedFormVersionId: true },
    });
    if (!type?.publishedFormVersionId) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_VISITOR_TYPE_NOT_FOUND,
        'This visitor type is no longer available.',
      );
    }
    const formVersionId = type.publishedFormVersionId;
    const hostId = await this.resolveHost(body.hostEmployeeId);
    const purposeItemId = await this.checkPurposeItem(body.purposeItemId);
    const now = new Date();
    const window = {
      expectedFrom: new Date(body.expectedFrom),
      expectedTo: new Date(body.expectedTo),
    };
    await this.checkTiming(site, window, now, true);
    const max = Math.min(
      INVITE_MAX_VISITORS,
      await this.config.resolve('invite.maxVisitorsPerInvite', { siteId: site.id }),
    );
    if (body.visitors.length > max) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        InviteErrorCode.INVITE_TOO_MANY_VISITORS,
        `An invite can name at most ${max} people.`,
        { max },
      );
    }
    const identifier = await this.config.resolve('visitor.identifier', {});
    // An admin (invite.manage) may invite on a host's behalf; recorded as a fact, not a name.
    const onBehalf = hostId !== (await this.myEmployeeId());
    const id = uuidv7();
    const note = body.note?.trim() || null;
    await this.db.write(async (tx) => {
      await tx.invite.create({
        data: {
          id,
          tenantId,
          siteId: site.id,
          gateId,
          visitorTypeId: type.id,
          hostEmployeeId: hostId,
          createdBy: principal.userId,
          ...window,
          purpose: body.purpose,
          purposeItemId,
          note,
          status: 'ACTIVE',
          visitorCount: body.visitors.length,
        },
      });
      for (const person of body.visitors) {
        const visitorId = await this.inviteVisitor(tx, identifier.type, person);
        await tx.visit.create({
          data: {
            id: uuidv7(),
            tenantId,
            siteId: site.id,
            visitorId,
            visitorTypeId: type.id,
            // The form the guard will see; the arrival stores the version actually submitted.
            formVersionId,
            hostEmployeeId: hostId,
            purpose: body.purpose,
            purposeItemId,
            status: VisitStatus.INVITED,
            inviteId: id,
            inviteeName: person.name,
            inviteeMobile: person.mobile,
            inviteeCompany: person.company?.trim() || null,
            inviteeEmail: person.email ?? null,
          },
        });
      }
      await this.audit.record(tx, {
        action: 'INVITE.CREATED',
        entity: 'Invite',
        entityId: id,
        entityLabel: inviteAuditLabel(
          localDate(window.expectedFrom, site.timezone),
          body.visitors.length,
        ),
        meta: {
          siteId: site.id,
          gateId,
          visitorType: type.code,
          hostEmployeeId: hostId,
          onBehalf,
          people: body.visitors.length,
          expectedFrom: window.expectedFrom.toISOString(),
          expectedTo: window.expectedTo.toISOString(),
          hasNote: note !== null,
        },
      });
    });
    this.notify({ inviteId: id, siteId: site.id, hostEmployeeId: hostId });
    return this.toInvite(await this.loadVisible(id), true);
  }

  /**
   * `PUT /invites/:id`: new window, purpose, note or gate while the invite is ACTIVE. People who
   * already arrived keep their visit as it is; people still INVITED get the new purpose.
   *
   * @returns The invite (unchanged when nothing differs: no audit, no event).
   * @throws AppException 404 INVITE_NOT_FOUND, 409 INVITE_NOT_ACTIVE, 400 window/purpose errors.
   * @sideeffect Audit `INVITE.UPDATED` (times/gate from→to, purpose/note "[changed]").
   */
  async update(id: string, body: UpdateInvite): Promise<Invite> {
    const row = await this.loadVisible(id);
    if (row.status !== 'ACTIVE') throw notActive();
    const gateId = await this.checkGate(body.gateId, row.siteId);
    const purposeItemId = await this.checkPurposeItem(body.purposeItemId);
    const after = {
      expectedFrom: new Date(body.expectedFrom),
      expectedTo: new Date(body.expectedTo),
      gateId,
      purpose: body.purpose,
      purposeItemId,
      note: body.note?.trim() || null,
    };
    const changes = inviteChanges(row, after);
    if (changes.length === 0) return this.toInvite(row, true);
    const now = new Date();
    await this.checkTiming(
      row.site,
      after,
      now,
      after.expectedFrom.getTime() !== row.expectedFrom.getTime(),
    );
    await this.db.write(async (tx) => {
      await lockInvite(tx, id);
      const { count } = await tx.invite.updateMany({
        where: { id, status: 'ACTIVE' },
        data: after,
      });
      if (count !== 1) throw notActive();
      // The guard's list and the arrival read the purpose from the visit rows.
      await tx.visit.updateMany({
        where: { inviteId: id, status: VisitStatus.INVITED },
        data: { purpose: after.purpose, purposeItemId },
      });
      await this.audit.record(tx, {
        action: 'INVITE.UPDATED',
        entity: 'Invite',
        entityId: id,
        entityLabel: inviteAuditLabel(
          localDate(after.expectedFrom, row.site.timezone),
          row.visitorCount,
        ),
        changes,
      });
    });
    this.notify({ inviteId: id, siteId: row.siteId, hostEmployeeId: row.hostEmployeeId });
    return this.toInvite(await this.loadVisible(id), true);
  }

  /**
   * `POST /invites/:id/cancel`: cancels the invite; everybody still INVITED becomes CANCELLED.
   * People who already arrived keep their visits.
   *
   * @returns The cancelled invite.
   * @throws AppException 404 INVITE_NOT_FOUND, 409 INVITE_NOT_ACTIVE.
   * @sideeffect `INVITE.VISITOR_CANCELLED` per person + `INVITE.CANCELLED` (meta counts,
   *             `hasReason`; the reason text is stored on the invite, not in the audit).
   */
  async cancel(id: string, body: CancelInvite): Promise<Invite> {
    const principal = requirePrincipal();
    const row = await this.loadVisible(id);
    if (row.status !== 'ACTIVE') throw notActive();
    const now = new Date();
    const reason = body.reason?.trim() || null;
    await this.db.write(async (tx) => {
      await lockInvite(tx, id);
      const pending = await tx.visit.findMany({
        where: { inviteId: id, status: VisitStatus.INVITED },
        select: { id: true },
      });
      for (const v of pending) {
        assertTransition(VisitStatus.INVITED, VisitStatus.CANCELLED);
        const { count } = await tx.visit.updateMany({
          where: { id: v.id, status: VisitStatus.INVITED },
          data: { status: VisitStatus.CANCELLED },
        });
        if (count !== 1)
          throw notActive('Someone on this invite just arrived. Refresh and try again.');
        await this.audit.record(tx, {
          action: 'INVITE.VISITOR_CANCELLED',
          entity: 'Visit',
          entityId: v.id,
          entityLabel: visitAuditLabel(null),
          meta: { inviteId: id, cause: 'INVITE_CANCELLED' },
        });
      }
      const { count } = await tx.invite.updateMany({
        where: { id, status: 'ACTIVE' },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelledBy: principal.userId,
          cancelReason: reason,
        },
      });
      if (count !== 1) throw notActive();
      await this.audit.record(tx, {
        action: 'INVITE.CANCELLED',
        entity: 'Invite',
        entityId: id,
        entityLabel: inviteAuditLabel(
          localDate(row.expectedFrom, row.site.timezone),
          row.visitorCount,
        ),
        changes: [{ field: 'status', from: row.status, to: 'CANCELLED' }],
        meta: { visitorsCancelled: pending.length, hasReason: reason !== null },
      });
    });
    this.notify({ inviteId: id, siteId: row.siteId, hostEmployeeId: row.hostEmployeeId });
    return this.toInvite(await this.loadVisible(id), true);
  }

  /**
   * `POST /invites/:id/visitors/:visitId/cancel`: takes one person off the invite. When nobody is
   * left to arrive the invite becomes COMPLETED (someone came) or CANCELLED (nobody did).
   *
   * @returns The invite.
   * @throws AppException 404 INVITE_NOT_FOUND / INVITE_VISITOR_NOT_FOUND, 409 INVITE_NOT_ACTIVE.
   * @sideeffect `INVITE.VISITOR_CANCELLED` (entity Visit) + the invite status change, if any.
   */
  async cancelVisitor(id: string, visitId: string, body: CancelInvite): Promise<Invite> {
    const row = await this.loadVisible(id);
    if (!row.visits.some((v) => v.id === visitId)) throw visitorNotFound();
    if (row.status !== 'ACTIVE') throw notActive();
    const now = new Date();
    await this.db.write(async (tx) => {
      await lockInvite(tx, id);
      assertTransition(VisitStatus.INVITED, VisitStatus.CANCELLED);
      const { count } = await tx.visit.updateMany({
        where: { id: visitId, inviteId: id, status: VisitStatus.INVITED },
        data: { status: VisitStatus.CANCELLED },
      });
      if (count !== 1) throw notActive('This person has already arrived or been removed.');
      await this.audit.record(tx, {
        action: 'INVITE.VISITOR_CANCELLED',
        entity: 'Visit',
        entityId: visitId,
        entityLabel: visitAuditLabel(null),
        meta: { inviteId: id, cause: 'HOST', hasReason: !!body.reason?.trim() },
      });
      await refreshInviteStatus(tx, this.audit, id, now, 'VISITOR_CANCELLED');
    });
    this.notify({ inviteId: id, siteId: row.siteId, hostEmployeeId: row.hostEmployeeId });
    return this.toInvite(await this.loadVisible(id), true);
  }

  /* ------------------------------------------------------------------------------ reads -- */

  /**
   * One invite (own, or any with invite.manage).
   *
   * @param id - Invite id.
   * @returns The invite with its people.
   * @throws AppException 404 INVITE_NOT_FOUND.
   */
  async get(id: string): Promise<Invite> {
    return this.toInvite(await this.loadVisible(id), true);
  }

  /**
   * `GET /invites/mine` (host or creator) and `GET /invites` (invite.manage).
   *
   * @param query - Day range (site-local, window overlap), status, site, search.
   * @param all   - true for the tenant-wide list.
   * @returns Up to 200 invites by `expectedFrom`.
   * @throws AppException 400 INVALID_RANGE.
   */
  async list(query: InviteListQuery, all: boolean): Promise<Invite[]> {
    const tz = await this.timezone();
    const from = query.from ?? localDate(new Date(), tz);
    const to = query.to ?? addDays(from, 30);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days < 1 || days > MAX_LIST_DAYS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'INVALID_RANGE',
        `Choose a date range of 1 to ${MAX_LIST_DAYS} days with "from" before "to".`,
      );
    }
    const q = all ? query.q?.trim() : undefined;
    const rows = await this.db.client.invite.findMany({
      where: {
        ...(all ? {} : await this.ownWhereStrict()),
        expectedTo: { gt: startOfLocalDay(from, tz) },
        expectedFrom: { lt: startOfLocalDay(addDays(to, 1), tz) },
        ...(query.status ? { status: query.status } : {}),
        ...(all && query.siteId ? { siteId: query.siteId } : {}),
        ...(q
          ? {
              OR: [
                { host: { name: { contains: q, mode: 'insensitive' as const } } },
                {
                  visits: {
                    some: {
                      OR: [
                        { inviteeName: { contains: q, mode: 'insensitive' as const } },
                        { inviteeMobile: { contains: q } },
                        { inviteeCompany: { contains: q, mode: 'insensitive' as const } },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
      },
      include: INVITE_INCLUDE,
      orderBy: [{ expectedFrom: 'asc' }, { id: 'asc' }],
      take: LIST_LIMIT,
    });
    const manage = this.canManage();
    const mine = manage ? null : await this.myIds();
    return rows.map((r) =>
      this.toInvite(
        r,
        manage || (!!mine && (r.createdBy === mine.userId || r.hostEmployeeId === mine.employeeId)),
      ),
    );
  }

  /**
   * `GET /invites/mine/day-pdf` (ADR-055): who is coming on one day (the caller's invites, host
   * or creator; time, name, mobile, company) as a PDF to share, e.g. on WhatsApp. Built from {@link list}, so ownership,
   * the day rule and mobile masking (full only with `visitor.mobile_view`, ADR-053) are exactly
   * what the host sees on "My invites".
   *
   * @param query - `date` (YYYY-MM-DD, site-local).
   * @returns The PDF bytes and the download file name.
   * @throws AppException 403 INVITE_SHARE_DISABLED when `invite.shareDayList` is off.
   * @sideeffect Audit `DATA_ACCESS.INVITE_LIST_EXPORTED` (date, counts, `fullMobiles`; never names
   *             or numbers), written before the file is returned.
   */
  async dayPdf(query: InviteDayPdfQuery): Promise<{ pdf: Buffer; fileName: string }> {
    if (!(await this.config.resolve('invite.shareDayList', {}))) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        InviteErrorCode.INVITE_SHARE_DISABLED,
        'Sharing the invite list is switched off for your organisation.',
      );
    }
    const principal = requirePrincipal();
    const [invites, me, primaryColor, timeFormat] = await Promise.all([
      this.list({ from: query.date, to: query.date }, false),
      this.db.client.user.findFirst({ where: { id: principal.userId }, select: { name: true } }),
      this.config.resolve('branding.primaryColor', {}),
      this.config.resolve('i18n.timeFormat', {}),
    ]);
    const peopleCount = inviteDayRows(invites, timeFormat).length;
    // An empty list is not worth a file (owner, 2026-12-22): say so instead of a blank PDF.
    // Nothing is exported, so nothing is audited.
    if (peopleCount === 0) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_DAY_EMPTY,
        'No visitors on this day.',
      );
    }
    const fullMobiles = principal.permissions.has('visitor.mobile_view');
    await this.audit.recordOutcome({
      action: 'DATA_ACCESS.INVITE_LIST_EXPORTED',
      entity: 'Invite',
      entityLabel: `Invite list ${query.date}`,
      // Counts and a flag only: the file's names and numbers never go into the audit trail.
      meta: {
        format: 'pdf',
        date: query.date,
        inviteCount: invites.length,
        // People printed (still on an invite; removed people and cancelled invites are left out).
        peopleCount,
        fullMobiles,
      },
    });
    const pdf = await buildInviteDayPdf({
      primaryColor,
      date: query.date,
      hostName: me?.name ?? '',
      fullMobiles,
      timeFormat,
      invites,
    });
    return { pdf, fileName: `invites_${query.date}.pdf` };
  }

  /** "Mine" even for invite.manage users (the host screen of an admin who is also a host). */
  private async ownWhereStrict(): Promise<Prisma.InviteWhereInput> {
    const { userId, employeeId } = await this.myIds();
    return { OR: [{ createdBy: userId }, ...(employeeId ? [{ hostEmployeeId: employeeId }] : [])] };
  }

  private async myIds(): Promise<{ userId: string; employeeId: string | null }> {
    return { userId: requirePrincipal().userId, employeeId: await this.myEmployeeId() };
  }

  /** "Today" zone for lists: the gate's site, else the first visible site. */
  private async timezone(): Promise<string> {
    const ctx = RequestContext.get();
    const siteId = ctx.siteId ?? requirePrincipal().siteIds[0] ?? null;
    const site = await this.db.client.site.findFirst({
      where: siteId ? { id: siteId } : {},
      select: { timezone: true },
    });
    return site?.timezone ?? DEFAULT_TIMEZONE;
  }

  /* ------------------------------------------------------------------------- guard side -- */

  /**
   * `GET /visits/expected` (visit.checkin): people expected at a site on a day.
   *
   * @param query - Site (default: device gate's site, else the user's first), day (default today
   *                at the site), search.
   * @returns INVITED and ARRIVED people whose window overlaps the day, ≤ 500.
   * @throws AppException 404 INVITE_SITE_NOT_FOUND (unknown or not one of the user's sites).
   */
  async expected(query: ExpectedVisitQuery): Promise<ExpectedVisitList> {
    const site = await this.expectedSite(query.siteId);
    if (!site) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        InviteErrorCode.INVITE_SITE_NOT_FOUND,
        'This site is not available.',
      );
    }
    const date = query.date ?? localDate(new Date(), site.timezone);
    const q = query.q?.trim();
    const items = await this.loadExpected(site, date, {
      status: { notIn: [VisitStatus.CANCELLED, VisitStatus.NO_SHOW] },
      ...(q
        ? {
            OR: [
              { inviteeName: { contains: q, mode: 'insensitive' as const } },
              { inviteeMobile: { contains: q } },
              { inviteeCompany: { contains: q, mode: 'insensitive' as const } },
              { host: { name: { contains: q, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    });
    return { siteId: site.id, date, items };
  }

  /**
   * Invites still waiting for one person today at the device gate's site (ADR-056), for the
   * check-in's number lookup (`GET /visitors/lookup`): the guard types the number and is offered
   * "Use invite" without opening the expected list. Same items and rules as {@link expected}
   * (window, `canArrive`, auto-approve, masked mobile), restricted to people still INVITED on an
   * ACTIVE invite and to the exact number.
   *
   * @param mobile - The person's 10-digit mobile (typed, or the found visitor's stored number).
   * @returns Matching invites by `expectedFrom` (usually zero or one); [] when the caller has no
   *          usable site. Never throws for a missing site: the lookup must keep working.
   */
  async waitingForMobile(mobile: string): Promise<ExpectedVisit[]> {
    const site = await this.expectedSite(undefined);
    if (!site) return [];
    const date = localDate(new Date(), site.timezone);
    return this.loadExpected(site, date, {
      status: VisitStatus.INVITED,
      inviteeMobile: mobile,
      invite: { status: 'ACTIVE' },
    });
  }

  /**
   * The site of the expected list: the requested one, else the device gate's, else the user's
   * first; only one of the caller's sites.
   *
   * @returns The site, or null when unknown / not the caller's.
   */
  private async expectedSite(
    requested: string | undefined,
  ): Promise<{ id: string; name: string; timezone: string } | null> {
    const ctx = RequestContext.get();
    const siteId = requested ?? ctx.siteId ?? requirePrincipal().siteIds[0] ?? null;
    const visible = visibleSiteIds();
    if (!siteId || (visible !== null && !visible.includes(siteId))) return null;
    return this.db.client.site.findFirst({
      where: { id: siteId },
      select: { id: true, name: true, timezone: true },
    });
  }

  /**
   * Invited people at a site whose window overlaps a site-local day, mapped to the guard's
   * {@link ExpectedVisit} (arrival window, `canArrive`, masked mobile). Today's list also has the
   * people of yesterday's or tomorrow's invites who may arrive right now: around midnight the
   * early / late grace (`invite.arrivalEarlyMinutes` / `invite.arrivalLateMinutes`) reaches into
   * the neighbouring day, and they could be checked in but were not listed.
   *
   * @param site  - The site.
   * @param date  - Site-local day.
   * @param where - Extra visit filter (status, search, mobile).
   * @returns Up to 500 items by window start, then name.
   */
  private async loadExpected(
    site: { id: string; name: string; timezone: string },
    date: string,
    where: Prisma.VisitWhereInput,
  ): Promise<ExpectedVisit[]> {
    const now = new Date();
    const [earlyMinutes, lateMinutes, autoApprove] = await Promise.all([
      this.config.resolve('invite.arrivalEarlyMinutes', { siteId: site.id }),
      this.config.resolve('invite.arrivalLateMinutes', { siteId: site.id }),
      this.config.resolve('invite.autoApprove', { siteId: site.id }),
    ]);
    const dayStart = startOfLocalDay(date, site.timezone);
    const dayEnd = startOfLocalDay(addDays(date, 1), site.timezone);
    const { invite: inviteWhere, ...rest } = where;
    const rows = await this.db.client.visit.findMany({
      where: {
        ...rest,
        siteId: site.id,
        inviteId: { not: null },
        invite: {
          ...(inviteWhere as Prisma.InviteWhereInput | undefined),
        },
        // AND, because a search already uses OR.
        AND: [
          {
            OR: [
              { invite: { expectedFrom: { lt: dayEnd }, expectedTo: { gt: dayStart } } },
              ...(now >= dayStart && now < dayEnd
                ? [
                    {
                      status: VisitStatus.INVITED,
                      invite: {
                        status: 'ACTIVE',
                        // The same window as arrivalWindow(): from - early … to + late.
                        expectedFrom: { lte: new Date(now.getTime() + earlyMinutes * 60_000) },
                        expectedTo: { gte: new Date(now.getTime() - lateMinutes * 60_000) },
                      },
                    },
                  ]
                : []),
            ],
          },
        ],
      },
      include: EXPECTED_INCLUDE,
      orderBy: [{ invite: { expectedFrom: 'asc' } }, { inviteeName: 'asc' }],
      take: EXPECTED_LIMIT,
    });
    // The guard (no visitor.mobile_view) gets the number masked only; the arrival check-in takes
    // the full one from the invite on the server (ADR-053).
    const fullMobile = requirePrincipal().permissions.has('visitor.mobile_view');
    const items: ExpectedVisit[] = [];
    for (const v of rows) {
      const inv = v.invite;
      // inviteId is filtered non-null above; the relation is therefore always loaded.
      if (!inv) continue;
      const win = arrivalWindow(
        { expectedFrom: inv.expectedFrom, expectedTo: inv.expectedTo, earlyMinutes, lateMinutes },
        now,
      );
      const state = inviteVisitorState(v.status);
      items.push({
        visitId: v.id,
        inviteId: inv.id,
        name: v.inviteeName ?? '',
        ...inviteeMobile(v.inviteeMobile, fullMobile),
        company: v.inviteeCompany,
        email: v.inviteeEmail,
        state,
        visitStatus: v.status,
        visitorType: v.visitorType,
        host: v.host,
        purpose: v.purpose,
        purposeItemId: v.purposeItemId,
        note: inv.note,
        site: { id: site.id, name: site.name },
        gate: inv.gate,
        expectedFrom: inv.expectedFrom.toISOString(),
        expectedTo: inv.expectedTo.toISOString(),
        arrival: win.state,
        arrivalOpensAt: win.opensAt.toISOString(),
        arrivalClosesAt: win.closesAt.toISOString(),
        canArrive: state === 'INVITED' && inv.status === 'ACTIVE' && canArriveIn(win.state),
        autoApprove,
        badgeNo: v.badgeNo,
        checkInAt: v.checkInAt?.toISOString() ?? null,
      });
    }
    return items;
  }

  /**
   * Checks that an invited visit may be checked in now by this device (VisitsService.create
   * with `inviteVisitId`). Read-only: the caller re-checks the status inside its transaction.
   *
   * @param visitId - The invited visit.
   * @param args    - The check-in's site (device), visitor type and host.
   * @param now     - Check-in time.
   * @returns Ids and whether the approval is skipped.
   * @throws AppException 404 INVITE_VISITOR_NOT_FOUND (also another site of the user's scope
   *         or another tenant), 409 INVITE_MISMATCH / INVITE_NOT_ACTIVE / INVITE_NOT_ARRIVABLE.
   */
  async arrivalContext(
    visitId: string,
    args: { siteId: string; visitorTypeId: string; hostEmployeeId: string },
    now: Date,
  ): Promise<InviteArrival> {
    const visit = await this.db.client.visit.findFirst({
      where: { id: visitId, inviteId: { not: null }, ...siteWhere() },
      select: {
        id: true,
        status: true,
        siteId: true,
        visitorTypeId: true,
        hostEmployeeId: true,
        inviteeMobile: true,
        invite: { select: { id: true, status: true, expectedFrom: true, expectedTo: true } },
      },
    });
    if (!visit?.invite) throw visitorNotFound();
    if (visit.siteId !== args.siteId) {
      throw mismatch('siteId', 'This visitor is expected at another site.');
    }
    if (visit.status !== VisitStatus.INVITED || visit.invite.status !== 'ACTIVE') {
      throw notActive('This invitation has already been used or cancelled.');
    }
    const [earlyMinutes, lateMinutes, autoApprove] = await Promise.all([
      this.config.resolve('invite.arrivalEarlyMinutes', { siteId: visit.siteId }),
      this.config.resolve('invite.arrivalLateMinutes', { siteId: visit.siteId }),
      this.config.resolve('invite.autoApprove', { siteId: visit.siteId }),
    ]);
    const win = arrivalWindow(
      {
        expectedFrom: visit.invite.expectedFrom,
        expectedTo: visit.invite.expectedTo,
        earlyMinutes,
        lateMinutes,
      },
      now,
    );
    if (!canArriveIn(win.state)) {
      throw new AppException(
        HttpStatus.CONFLICT,
        InviteErrorCode.INVITE_NOT_ARRIVABLE,
        win.state === 'TOO_EARLY'
          ? 'This invitation is not valid yet. Check the visitor in as a walk-in, or wait.'
          : 'This invitation has expired. Check the visitor in as a walk-in.',
        {
          state: win.state,
          opensAt: win.opensAt.toISOString(),
          closesAt: win.closesAt.toISOString(),
        },
      );
    }
    // The invite approved THIS host and type; a different one is a different visit.
    if (args.visitorTypeId !== visit.visitorTypeId) {
      throw mismatch('visitorTypeId', 'The visitor type differs from the invitation.');
    }
    if (args.hostEmployeeId !== visit.hostEmployeeId) {
      throw mismatch('hostEmployeeId', 'The host differs from the invitation.');
    }
    return {
      visitId: visit.id,
      inviteId: visit.invite.id,
      autoApprove,
      inviteeMobile: visit.inviteeMobile,
    };
  }

  /* -------------------------------------------------------------------------------- job -- */

  /**
   * INVITE_EXPIRY (every 5 minutes): people still INVITED after their window + late grace become
   * NO_SHOW and their invite becomes COMPLETED or EXPIRED. Idempotent: each invite is locked and
   * only INVITED rows move, so a second run (or two processes) changes nothing.
   *
   * @param now - Tick time.
   * @returns `{ invites, visits }` closed (counts only).
   * @sideeffect `VISIT.MARKED_NO_SHOW` per person, `INVITE.COMPLETED|EXPIRED` per invite (SYSTEM
   *             actor); SSE `invite.updated`.
   */
  async expire(now: Date): Promise<Record<string, unknown>> {
    const candidates = await this.db.client.invite.findMany({
      where: { status: 'ACTIVE', expectedTo: { lt: now } },
      select: { id: true, siteId: true, expectedTo: true },
      orderBy: { expectedTo: 'asc' },
      take: EXPIRE_PER_RUN,
    });
    const lateBySite = new Map<string, number>();
    let invites = 0;
    let visits = 0;
    for (const c of candidates) {
      let late = lateBySite.get(c.siteId);
      if (late === undefined) {
        late = await this.config.resolve('invite.arrivalLateMinutes', { siteId: c.siteId });
        lateBySite.set(c.siteId, late);
      }
      if (!isInvitePastGrace(c.expectedTo, late, now)) continue;
      let refresh: InviteRefresh | null = null;
      let moved = 0;
      await this.db.write(async (tx) => {
        // Reset per attempt: the transaction may run again after a deadlock.
        refresh = null;
        moved = 0;
        await lockInvite(tx, c.id);
        const pending = await tx.visit.findMany({
          where: { inviteId: c.id, status: VisitStatus.INVITED },
          select: { id: true },
        });
        for (const v of pending) {
          assertTransition(VisitStatus.INVITED, VisitStatus.NO_SHOW);
          const { count } = await tx.visit.updateMany({
            where: { id: v.id, status: VisitStatus.INVITED },
            data: { status: VisitStatus.NO_SHOW },
          });
          if (count !== 1) continue;
          moved += 1;
          await this.audit.record(tx, {
            action: 'VISIT.MARKED_NO_SHOW',
            entity: 'Visit',
            entityId: v.id,
            entityLabel: visitAuditLabel(null),
            meta: { inviteId: c.id, expectedTo: c.expectedTo.toISOString(), lateMinutes: late },
          });
        }
        refresh = await refreshInviteStatus(tx, this.audit, c.id, now, 'JOB');
      });
      visits += moved;
      const r = refresh as InviteRefresh | null;
      if (r?.changed || moved > 0) {
        invites += 1;
        if (r) this.notify(r);
      }
    }
    return { invites, visits };
  }
}
