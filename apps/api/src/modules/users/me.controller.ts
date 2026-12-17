/**
 * @file me.controller.ts
 * @module users
 *
 * `GET /api/v1/me` (ROADMAP §3.1): the logged-in user. Requires a valid access token (global
 * JWT guard) but no permission. Not audited: it returns the caller's own profile only.
 */
import { Controller, Get } from '@nestjs/common';
import type { AuthUser } from '@entrygate/shared';
import { RequestContext } from '../../common/context/request-context.js';
import { UsersService } from './users.service.js';

/** The current user's profile. */
@Controller('me')
export class MeController {
  /** @param users - Tenant-scoped user reads. */
  constructor(private readonly users: UsersService) {}

  /**
   * @returns The AuthUser of the access token's user.
   */
  @Get()
  me(): Promise<AuthUser> {
    // The global JWT guard sets the principal before any non-public handler runs.
    const principal = RequestContext.get().principal;
    if (!principal) throw new Error('GET /me reached without a principal');
    return this.users.getAuthUser(principal.userId);
  }
}
