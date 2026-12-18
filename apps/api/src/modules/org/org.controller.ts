/**
 * @file org.controller.ts
 * @module org
 *
 *   GET /employees?search=&limit=   host picker (masked phone)   visit.checkin | invite.manage
 *   GET /gates                      gates of the user's sites    visit.checkin | visit.checkout | visit.view
 *                                                                | invite.create | invite.manage
 *
 * The invite permissions are here because the invite form (Step 8, ADR-038) needs the gate
 * list, and an admin inviting on behalf of a host needs the host picker. A plain host
 * (invite.create) does not get the employee list: they only invite for themselves.
 *
 * `GET /gates` is not in contracts/visits.ts yet; the web app's gate selector (api/gate.ts)
 * already calls it and tolerates its absence. Response: `{ items: [{ id, name, siteId, siteName }] }`.
 */
import { Controller, Get, Query } from '@nestjs/common';
import type { EmployeeSummary } from '@entrygate/shared';
import { z } from 'zod';
import { RequireAnyPermission } from '../../common/auth/auth.decorators.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { type GateOption, OrgService } from './org.service.js';

/** Query of the host picker. */
class EmployeeSearchDto extends createZodDto(
  z.object({
    search: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
) {}

/** Host picker and gate list. */
@Controller()
export class OrgController {
  /** @param org - Service. */
  constructor(private readonly org: OrgService) {}

  /**
   * @param query - `search`, `limit` (≤ 50, default 20).
   * @returns Matching hosts.
   */
  @Get('employees')
  @RequireAnyPermission('visit.checkin', 'invite.manage')
  employees(@Query() query: EmployeeSearchDto): Promise<EmployeeSummary[]> {
    return this.org.searchEmployees(query.search, query.limit);
  }

  /** @returns `{ items }`: gates of the user's sites. */
  @Get('gates')
  @RequireAnyPermission(
    'visit.checkin',
    'visit.checkout',
    'visit.view',
    'invite.create',
    'invite.manage',
  )
  async gates(): Promise<{ items: GateOption[] }> {
    return { items: await this.org.listGates() };
  }
}
