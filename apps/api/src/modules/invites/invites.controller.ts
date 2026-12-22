/**
 * @file invites.controller.ts
 * @module invites
 *
 * Invite routes (Phase 2 Step 8, ADR-038; contract `packages/shared/src/contracts/invites.ts`):
 *   POST /invites                               create                    invite.create | invite.manage
 *   GET  /invites/mine                          own invites               invite.create | invite.manage
 *   GET  /invites/mine/day-pdf                  own invites of a day, PDF invite.create | invite.manage
 *   GET  /invites                               every invite of the tenant invite.manage
 *   GET  /invites/:id                           detail (own, or manage)   invite.create | invite.manage
 *   PUT  /invites/:id                           window / purpose / note   invite.create | invite.manage
 *   POST /invites/:id/cancel                    cancel the invite         invite.create | invite.manage
 *   POST /invites/:id/visitors/:visitId/cancel  take one person off       invite.create | invite.manage
 *
 * The guard's `GET /visits/expected` is declared on VisitsController (before `/visits/:id`), and
 * the arrival is `POST /visits` with `inviteVisitId`. Ownership (host or creator, else
 * invite.manage) is enforced by InvitesService; a foreign invite answers 404.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  CancelInviteSchema,
  CreateInviteSchema,
  type Invite,
  InviteDayPdfQuerySchema,
  InviteListQuerySchema,
  type InviteListResponse,
  UpdateInviteSchema,
} from '@entrygate/shared';
import type { Response } from 'express';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { InvitesService } from './invites.service.js';

/** Create body. */
class CreateInviteDto extends createZodDto(CreateInviteSchema) {}
/** Update body. */
class UpdateInviteDto extends createZodDto(UpdateInviteSchema) {}
/** Cancel body (`{ reason? }`). */
class CancelInviteDto extends createZodDto(CancelInviteSchema) {}
/** List query. */
class InviteListQueryDto extends createZodDto(InviteListQuerySchema) {}
/** Day-PDF query (`date`). */
class InviteDayPdfQueryDto extends createZodDto(InviteDayPdfQuerySchema) {}

/** Host / admin invite routes. */
@Controller('invites')
export class InvitesController {
  /** @param invites - Service. */
  constructor(private readonly invites: InvitesService) {}

  /**
   * @param body - Site, type, window, purpose, note, people.
   * @returns The invite (201). Audited `INVITE.CREATED`.
   */
  @Post()
  @RequireAnyPermission('invite.create', 'invite.manage')
  create(@Body() body: CreateInviteDto): Promise<Invite> {
    return this.invites.create(body);
  }

  /**
   * @param query - from/to/status.
   * @returns `{ items }`: invites the caller hosts or created.
   */
  @Get('mine')
  @RequireAnyPermission('invite.create', 'invite.manage')
  async mine(@Query() query: InviteListQueryDto): Promise<InviteListResponse> {
    return { items: await this.invites.list(query, false) };
  }

  /**
   * Declared before `:id` (Express matches in order; `mine/day-pdf` is two segments anyway).
   *
   * @param query - `date` (YYYY-MM-DD).
   * @param res   - Response the PDF is written to.
   * @throws AppException 403 INVITE_SHARE_DISABLED (`invite.shareDayList` off).
   * @sideeffect Audit `DATA_ACCESS.INVITE_LIST_EXPORTED`.
   */
  @Get('mine/day-pdf')
  @RequireAnyPermission('invite.create', 'invite.manage')
  async dayPdf(@Query() query: InviteDayPdfQueryDto, @Res() res: Response): Promise<void> {
    const { pdf, fileName } = await this.invites.dayPdf(query);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    // Personal data: never kept by a browser or proxy cache.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  }

  /**
   * @param query - from/to/status/siteId/q.
   * @returns `{ items }`: every invite of the tenant.
   */
  @Get()
  @RequirePermission('invite.manage')
  async all(@Query() query: InviteListQueryDto): Promise<InviteListResponse> {
    return { items: await this.invites.list(query, true) };
  }

  /**
   * @param id - Invite id.
   * @returns The invite with its people.
   */
  @Get(':id')
  @RequireAnyPermission('invite.create', 'invite.manage')
  get(@Param('id', UuidParam) id: string): Promise<Invite> {
    return this.invites.get(id);
  }

  /**
   * @param id   - Invite id.
   * @param body - New window / purpose / note / gate.
   * @returns The invite. Audited `INVITE.UPDATED` (nothing when unchanged).
   */
  @Put(':id')
  @RequireAnyPermission('invite.create', 'invite.manage')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateInviteDto): Promise<Invite> {
    return this.invites.update(id, body);
  }

  /**
   * @param id   - Invite id.
   * @param body - `{ reason? }`.
   * @returns The cancelled invite. Audited `INVITE.CANCELLED` (+ one `INVITE.VISITOR_CANCELLED` per person).
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission('invite.create', 'invite.manage')
  cancel(@Param('id', UuidParam) id: string, @Body() body: CancelInviteDto): Promise<Invite> {
    return this.invites.cancel(id, body);
  }

  /**
   * @param id      - Invite id.
   * @param visitId - The person's visit id.
   * @param body    - `{ reason? }`.
   * @returns The invite. Audited `INVITE.VISITOR_CANCELLED`.
   */
  @Post(':id/visitors/:visitId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission('invite.create', 'invite.manage')
  cancelVisitor(
    @Param('id', UuidParam) id: string,
    @Param('visitId', UuidParam) visitId: string,
    @Body() body: CancelInviteDto,
  ): Promise<Invite> {
    return this.invites.cancelVisitor(id, visitId, body);
  }
}
