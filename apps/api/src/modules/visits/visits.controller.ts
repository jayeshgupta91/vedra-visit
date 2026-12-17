/**
 * @file visits.controller.ts
 * @module visits
 *
 * Visit routes (DEMO_PLAN §3, contracts/visits.ts):
 *   POST /visits                 check-in (`x-gate-id`)               visit.checkin
 *   POST /visits/checkout        { qrToken } | { visitId }            visit.checkout
 *   POST /visits/:id/override    admit without approval (reason)      visit.override
 *   GET  /visits/inside          on the premises now                  visit.view
 *   GET  /visits/pending         waiting for approval                 visit.view
 *   GET  /visits/mine            the host's visits, last 7 days        approval.decide
 *   GET  /visits?from&to&status&q today's log / search                visit.view
 *   GET  /visits/:id             detail (audited view)                visit.view
 *   PATCH /visits/:id            supervisor edit / extend stay (reason) visit.edit   (ADR-026)
 *
 *   GET  /approvals/mine         the host's pending visits            approval.decide
 *   POST /approvals/:visitId/decision  APPROVE / REJECT               approval.decide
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
  type Checkout,
  CheckoutSchema,
  CreateVisitSchema,
  EditVisitSchema,
  OverrideSchema,
  type VisitDetail,
  type VisitListResponse,
  VisitSearchQuerySchema,
  type VisitSummary,
} from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { VisitsService } from './visits.service.js';

/** Check-in body. */
class CreateVisitDto extends createZodDto(CreateVisitSchema) {}
/** Override body. */
class OverrideDto extends createZodDto(OverrideSchema) {}
/** List query. */
class VisitSearchDto extends createZodDto(VisitSearchQuerySchema) {}
/** Supervisor edit body. */
class EditVisitDto extends createZodDto(EditVisitSchema) {}
/** Host decision body. */
class ApprovalDecisionDto extends createZodDto(ApprovalDecisionSchema) {}

/** Gate-side visit routes. */
@Controller('visits')
export class VisitsController {
  /** @param visits - Service. */
  constructor(private readonly visits: VisitsService) {}

  /**
   * @param body - Check-in request.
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
  @RequirePermission('visit.override')
  override(@Param('id', UuidParam) id: string, @Body() body: OverrideDto): Promise<VisitSummary> {
    return this.visits.override(id, body.reason);
  }

  /** @returns `{ items }`: visitors inside now. */
  @Get('inside')
  @RequirePermission('visit.view')
  async inside(): Promise<VisitListResponse> {
    return { items: await this.visits.inside() };
  }

  /** @returns `{ items }`: the signed-in host's visits, today and the previous 7 days. */
  @Get('mine')
  @RequirePermission('approval.decide')
  async mine(): Promise<VisitListResponse> {
    return { items: await this.visits.mineAsHost() };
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

/** Host approval routes. */
@Controller('approvals')
@RequirePermission('approval.decide')
export class ApprovalsController {
  /** @param visits - Service (approvals are part of the visit lifecycle). */
  constructor(private readonly visits: VisitsService) {}

  /** @returns `{ items }`: visits waiting for the logged-in host (polled by the ring screen). */
  @Get('mine')
  async mine(): Promise<VisitListResponse> {
    return { items: await this.visits.pendingForMe() };
  }

  /**
   * @param visitId - Visit id.
   * @param body    - `{ decision, remarks? }`.
   * @returns The visit after the decision. Audited `APPROVAL.APPROVED` / `APPROVAL.REJECTED`.
   */
  @Post(':visitId/decision')
  @HttpCode(HttpStatus.OK)
  decide(
    @Param('visitId', UuidParam) visitId: string,
    @Body() body: ApprovalDecisionDto,
  ): Promise<VisitSummary> {
    return this.visits.decide(visitId, body.decision, body.remarks);
  }
}
