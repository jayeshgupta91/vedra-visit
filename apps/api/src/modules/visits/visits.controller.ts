/**
 * @file visits.controller.ts
 * @module visits
 *
 * Visit routes (DEMO_PLAN §3, contracts/visits.ts):
 *   POST /visits                 check-in (`x-gate-id`); with `inviteVisitId` the arrival of an
 *                                invited visitor (ADR-038)            visit.checkin
 *   GET  /visits/expected        invited people expected today        visit.checkin (ADR-038)
 *   POST /visits/checkout        { qrToken } | { visitId }            visit.checkout
 *   POST /visits/:id/override    admit without approval (reason)      visit.override | visit.checkin*
 *   POST /visits/:id/checkout/undo  reopen a just-closed visit (reason) visit.checkout (ADR-034)
 *   POST /visits/:id/met         the host confirms the meeting        approval.decide** (ADR-050)
 *   POST /visits/:id/badge/pdf   allow + record a PDF of the pass     visit.checkin (ADR-064)
 *   GET  /visits/inside          on the premises now                  visit.view
 *   GET  /visits/pending         waiting for approval                 visit.view
 *   GET  /visits/mine            all the host's visits, paged         approval.decide
 *   GET  /visits?from&to&status&q today's log / search                visit.view
 *   GET  /visits/:id             detail (audited view)                visit.view
 *   PATCH /visits/:id            supervisor edit / extend stay (reason) visit.edit   (ADR-026)
 *
 *   GET  /approvals/mine         the approver's pending visits        approval.decide
 *   GET  /approvals/visit/:visitId  approval chain of a visit         approval.decide | visit.view
 *   POST /approvals/:visitId/decision  APPROVE / REJECT               approval.decide
 *
 * * A gate user without visit.override may override only after the approval chain timed out with
 *   `onFinalTimeout = GUARD_OVERRIDE`; the service enforces that (ADR-034).
 * ** Only the visit's own host (the employee linked to the caller); admins and other hosts get
 *   403 NOT_YOUR_VISIT from the service (ADR-050).
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApprovalDecisionSchema,
  type ApprovalChain,
  type Checkout,
  CheckoutSchema,
  CreateVisitSchema,
  EditVisitSchema,
  type ExpectedVisitList,
  ExpectedVisitQuerySchema,
  type HostVisitPage,
  HostVisitQuerySchema,
  OverrideSchema,
  UndoCheckoutSchema,
  type VisitDetail,
  type VisitListResponse,
  VisitSearchQuerySchema,
  type VisitSummary,
} from '@entrygate/shared';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { InvitesService } from '../invites/invites.service.js';
import { VisitsService } from './visits.service.js';

/** Expected-list query (Step 8). */
class ExpectedVisitQueryDto extends createZodDto(ExpectedVisitQuerySchema) {}
/** Check-in body. */
class CreateVisitDto extends createZodDto(CreateVisitSchema) {}
/** Override body. */
class OverrideDto extends createZodDto(OverrideSchema) {}
/** List query. */
class VisitSearchDto extends createZodDto(VisitSearchQuerySchema) {}
/** Filters and paging of the host's own visits. */
class HostVisitQueryDto extends createZodDto(HostVisitQuerySchema) {}
/** Supervisor edit body. */
class EditVisitDto extends createZodDto(EditVisitSchema) {}
/** Undo-checkout body (`{ reason }`). */
class UndoCheckoutDto extends createZodDto(UndoCheckoutSchema) {}
/** Host decision body. */
class ApprovalDecisionDto extends createZodDto(ApprovalDecisionSchema) {}

/** Gate-side visit routes. */
@Controller('visits')
export class VisitsController {
  /**
   * @param visits  - Service.
   * @param invites - Expected list of invited visitors (ADR-038).
   */
  constructor(
    private readonly visits: VisitsService,
    private readonly invites: InvitesService,
  ) {}

  /**
   * @param body - Check-in request (with `inviteVisitId` for an invited visitor's arrival).
   * @returns CHECKED_IN (badge + QR) or PENDING_APPROVAL. Audited.
   */
  @Post()
  @RequirePermission('visit.checkin')
  create(@Body() body: CreateVisitDto): Promise<VisitSummary> {
    return this.visits.create(body);
  }

  /**
   * @param body - `{ qrToken }` or `{ visitId }`.
   * @returns The checked-out visit. Audited `VISIT.CHECKED_OUT`.
   */
  @Post('checkout')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('visit.checkout')
  checkout(@Body(new ZodValidationPipe(CheckoutSchema)) body: Checkout): Promise<VisitSummary> {
    return this.visits.checkout(body);
  }

  /**
   * @param id   - Visit id.
   * @param body - `{ reason }`.
   * @returns The admitted visit. Audited `VISIT.OVERRIDDEN`.
   */
  @Post(':id/override')
  @HttpCode(HttpStatus.OK)
  // visit.checkin is let through so a guard can admit after a GUARD_OVERRIDE timeout; the service
  // refuses (403) a gate user without visit.override in every other case.
  @RequireAnyPermission('visit.override', 'visit.checkin')
  override(@Param('id', UuidParam) id: string, @Body() body: OverrideDto): Promise<VisitSummary> {
    return this.visits.override(id, body.reason);
  }

  /**
   * Reopens a visit checked out by mistake, inside `visit.checkoutUndoSeconds`.
   * @param id   - Visit id.
   * @param body - `{ reason }`.
   * @returns The visit, CHECKED_IN again. Audited `VISIT.CHECKOUT_UNDONE`.
   */
  @Post(':id/checkout/undo')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('visit.checkout')
  undoCheckout(
    @Param('id', UuidParam) id: string,
    @Body() body: UndoCheckoutDto,
  ): Promise<VisitSummary> {
    return this.visits.undoCheckout(id, body.reason);
  }

  /**
   * "Met host": the visit's host confirms the visitor has met them (one tap, no body).
   * @param id - Visit id.
   * @returns The visit with `hostMetAt`. Audited `VISIT.HOST_MET`; idempotent.
   */
  @Post(':id/met')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approval.decide')
  markHostMet(@Param('id', UuidParam) id: string): Promise<VisitSummary> {
    return this.visits.markHostMet(id);
  }

  /**
   * Asked before the web app makes a PDF of the visitor pass to share.
   * @param id - Visit id.
   * @returns Nothing (204). Audited `VISIT.BADGE_PDF_CREATED`.
   */
  @Post(':id/badge/pdf')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('visit.checkin')
  recordBadgePdf(@Param('id', UuidParam) id: string): Promise<void> {
    return this.visits.recordBadgePdf(id);
  }

  /** @returns `{ items }`: visitors inside now. */
  @Get('inside')
  @RequirePermission('visit.view')
  async inside(): Promise<VisitListResponse> {
    return { items: await this.visits.inside() };
  }

  /**
   * @param query - q / status / from / to, cursor / limit.
   * @returns One page of the signed-in host's visits, newest first (ADR-062).
   */
  @Get('mine')
  @RequirePermission('approval.decide')
  mine(@Query() query: HostVisitQueryDto): Promise<HostVisitPage> {
    return this.visits.mineAsHost(query);
  }

  /**
   * The guard's "Expected today" list (Phase 2 Step 8, ADR-038). Declared before `:id` so the
   * literal path is matched first.
   *
   * @param query - siteId / date / q.
   * @returns People expected at the site on the day, with their arrival-window state.
   */
  @Get('expected')
  @RequirePermission('visit.checkin')
  expected(@Query() query: ExpectedVisitQueryDto): Promise<ExpectedVisitList> {
    return this.invites.expected(query);
  }

  /** @returns `{ items }`: visits waiting for approval. */
  @Get('pending')
  @RequirePermission('visit.view')
  async pending(): Promise<VisitListResponse> {
    return { items: await this.visits.pending() };
  }

  /**
   * @param query - from/to/status/q.
   * @returns `{ items }`, newest first, ≤ 200.
   */
  @Get()
  @RequirePermission('visit.view')
  async search(@Query() query: VisitSearchDto): Promise<VisitListResponse> {
    return { items: await this.visits.search(query) };
  }

  /**
   * @param id - Visit id.
   * @returns The detail. Audited `DATA_ACCESS.VISIT_VIEWED`.
   */
  @Get(':id')
  @RequirePermission('visit.view')
  detail(@Param('id', UuidParam) id: string): Promise<VisitDetail> {
    return this.visits.detail(id);
  }

  /**
   * @param id   - Visit id.
   * @param body - Purpose / customData / expectedOutAt (only what changes) + mandatory reason.
   * @returns The visit detail after the edit. Audited `VISIT.EDITED`.
   */
  @Patch(':id')
  @RequirePermission('visit.edit')
  edit(@Param('id', UuidParam) id: string, @Body() body: EditVisitDto): Promise<VisitDetail> {
    return this.visits.edit(id, body);
  }
}

/**
 * Approver routes. Permissions sit on each method, not the class: the guard merges handler and
 * class metadata per key, so a class-level approval.decide would also bind the chain view, which
 * gate users (visit.view) must be able to read.
 */
@Controller('approvals')
export class ApprovalsController {
  /** @param visits - Service (approvals are part of the visit lifecycle). */
  constructor(private readonly visits: VisitsService) {}

  /** @returns `{ items }`: visits waiting for the logged-in host (polled by the ring screen). */
  @Get('mine')
  @RequirePermission('approval.decide')
  async mine(): Promise<VisitListResponse> {
    return { items: await this.visits.pendingForMe() };
  }

  /**
   * @param visitId - Visit id.
   * @returns The visit's approval chain (steps, approvers, due times). Site-scoped.
   */
  @Get('visit/:visitId')
  @RequireAnyPermission('approval.decide', 'visit.view')
  chain(@Param('visitId', UuidParam) visitId: string): Promise<ApprovalChain> {
    return this.visits.chainView(visitId);
  }

  /**
   * @param visitId - Visit id.
   * @param body    - `{ decision, remarks? }`.
   * @returns The visit after the decision. Audited `APPROVAL.APPROVED` / `APPROVAL.REJECTED`.
   */
  @Post(':visitId/decision')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approval.decide')
  decide(
    @Param('visitId', UuidParam) visitId: string,
    @Body() body: ApprovalDecisionDto,
  ): Promise<VisitSummary> {
    return this.visits.decide(visitId, body.decision, body.remarks);
  }
}
