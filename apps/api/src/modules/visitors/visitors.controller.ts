/**
 * @file visitors.controller.ts
 * @module visitors
 *
 *   GET /visitors/lookup?identifier=   repeat-visitor auto-fill + watchlist status   visit.checkin
 * `?mobile=` is still accepted as an alias of `identifier` (clients written before ADR-024).
 */
import { Controller, Get, Query } from '@nestjs/common';
import { VISITOR_IDENTIFIER_MAX_LENGTH, type VisitorLookupResponse } from '@entrygate/shared';
import { z } from 'zod';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { VisitorsService } from './visitors.service.js';

const Raw = z.string().trim().min(1).max(VISITOR_IDENTIFIER_MAX_LENGTH);

/** Query of the lookup: `identifier`, or the legacy `mobile`. */
class LookupQueryDto extends createZodDto(
  z
    .object({ identifier: Raw.optional(), mobile: Raw.optional() })
    .refine((q) => q.identifier !== undefined || q.mobile !== undefined, {
      message: 'identifier is required',
      path: ['identifier'],
    })
    .transform((q) => ({ identifier: q.identifier ?? q.mobile ?? '' })),
) {}

/** Visitor lookup. */
@Controller('visitors')
export class VisitorsController {
  /** @param visitors - Service. */
  constructor(private readonly visitors: VisitorsService) {}

  /**
   * @param query - `identifier` (or `mobile`).
   * @returns Visitor (or null) and watchlist status. 400 IDENTIFIER_INVALID for a bad value.
   */
  @Get('lookup')
  @RequirePermission('visit.checkin')
  lookup(@Query() query: LookupQueryDto): Promise<VisitorLookupResponse> {
    return this.visitors.lookup(query.identifier);
  }
}
