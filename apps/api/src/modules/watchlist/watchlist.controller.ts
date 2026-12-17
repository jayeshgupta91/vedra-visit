/**
 * @file watchlist.controller.ts
 * @module watchlist
 *
 * Watchlist management routes (ADR-026, contracts/security.ts). Thin: validation by the shared
 * Zod schemas, permission by decorator, everything else in WatchlistService.
 *
 *   GET  /watchlist?search&action&active   list                watchlist.manage
 *   POST /watchlist                        add                 watchlist.manage   WATCHLIST.ENTRY_ADDED
 *   PUT  /watchlist/:id                    name/action/reason  watchlist.manage   WATCHLIST.ENTRY_UPDATED
 *   POST /watchlist/:id/status             (de)activate        watchlist.manage   WATCHLIST.ENTRY_(DE|RE)ACTIVATED
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  type PipeTransform,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  type CreateWatchlistEntry,
  CreateWatchlistEntrySchema,
  SetWatchlistStatusSchema,
  UpdateWatchlistEntrySchema,
  type WatchlistEntry,
  type WatchlistListResponse,
  WatchlistQuerySchema,
} from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto, toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { WatchlistErrorCode } from './watchlist-rules.js';
import { WatchlistService } from './watchlist.service.js';

/** `GET /watchlist` query. */
class WatchlistQueryDto extends createZodDto(WatchlistQuerySchema) {}
/** `PUT /watchlist/:id` body. */
class UpdateWatchlistEntryDto extends createZodDto(UpdateWatchlistEntrySchema) {}
/** `POST /watchlist/:id/status` body. */
class SetWatchlistStatusDto extends createZodDto(SetWatchlistStatusSchema) {}

/**
 * Validates `POST /watchlist`. Same as the global Zod pipe, except that a body whose ONLY problem
 * is "no mobile and no ID number" (the schema's refine) is answered with the contract's
 * 400 WATCHLIST_IDENTIFIER_REQUIRED; `details` keeps the usual `[{ path, message }]` shape so a
 * form can still highlight the field.
 */
@Injectable()
export class CreateWatchlistEntryPipe implements PipeTransform {
  /**
   * @param value - Raw body.
   * @returns The parsed body.
   * @throws AppException 400 WATCHLIST_IDENTIFIER_REQUIRED / ValidationFailedException.
   */
  transform(value: unknown): CreateWatchlistEntry {
    const result = CreateWatchlistEntrySchema.safeParse(value);
    if (result.success) return result.data;
    const issues = toValidationIssues(result.error.issues);
    if (result.error.issues.every((i) => i.code === 'custom')) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        WatchlistErrorCode.IDENTIFIER_REQUIRED,
        'Give a mobile number or an ID number.',
        issues,
      );
    }
    throw new ValidationFailedException(issues);
  }
}

/** Watchlist routes (security supervisor). */
@Controller('watchlist')
@RequirePermission('watchlist.manage')
export class WatchlistController {
  /** @param watchlist - Service. */
  constructor(private readonly watchlist: WatchlistService) {}

  /**
   * @param query - search / action / active.
   * @returns `{ items }`.
   */
  @Get()
  async list(@Query() query: WatchlistQueryDto): Promise<WatchlistListResponse> {
    return { items: await this.watchlist.list(query) };
  }

  /**
   * @param body - Name, mobile and/or ID number, action, reason.
   * @returns The new entry (201). Audited.
   */
  @Post()
  create(
    @Body(new CreateWatchlistEntryPipe()) body: CreateWatchlistEntry,
  ): Promise<WatchlistEntry> {
    return this.watchlist.create(body);
  }

  /**
   * @param id   - Entry id.
   * @param body - Name, action, reason.
   * @returns The entry. Audited when something changed.
   */
  @Put(':id')
  update(
    @Param('id', UuidParam) id: string,
    @Body() body: UpdateWatchlistEntryDto,
  ): Promise<WatchlistEntry> {
    return this.watchlist.update(id, body);
  }

  /**
   * @param id   - Entry id.
   * @param body - `{ isActive, reason }`.
   * @returns The entry. Audited with the reason.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(
    @Param('id', UuidParam) id: string,
    @Body() body: SetWatchlistStatusDto,
  ): Promise<WatchlistEntry> {
    return this.watchlist.setStatus(id, body);
  }
}
