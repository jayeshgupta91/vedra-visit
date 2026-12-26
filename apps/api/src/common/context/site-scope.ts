/**
 * @file site-scope.ts
 * @module common/context
 *
 * Site scoping of visit data (CLAUDE.md rule 4, SYSTEM_DESIGN §8): a guard or security user
 * sees only the sites in `users.site_ids`, unless the role holds `visit.view_all_sites`.
 * Services call {@link visibleSiteIds} and add `siteId: { in: … }` to visit queries.
 */
import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@entrygate/shared';
import { AppException } from '../errors/app.exception.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext, type Principal } from './request-context.js';

/**
 * @returns The authenticated principal of the request.
 * @throws AppException 401 when the request has none (should not happen behind the guard).
 */
export function requirePrincipal(): Principal {
  const principal = RequestContext.current()?.principal;
  if (!principal) {
    throw new AppException(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.UNAUTHENTICATED,
      'Please sign in again.',
    );
  }
  return principal;
}

/**
 * The sites whose visits the current user may see.
 *
 * @returns null = every site of the tenant (`visit.view_all_sites`); otherwise the user's sites.
 */
export function visibleSiteIds(): string[] | null {
  const principal = requirePrincipal();
  if (principal.permissions.has('visit.view_all_sites')) return null;
  return [...principal.siteIds];
}

/**
 * A Prisma `where` fragment for users who work at a site, i.e. the same rule as
 * {@link visibleSiteIds} seen from the site: assigned to it, or a role that sees every site.
 *
 * @param siteId - The site.
 * @returns The fragment (uses `OR`; combine with `AND` when the query has its own `OR`).
 */
export function worksAtSite(siteId: string): Prisma.UserWhereInput {
  return {
    OR: [
      { siteIds: { has: siteId } },
      { role: { permissions: { some: { permission: 'visit.view_all_sites' } } } },
    ],
  };
}

/**
 * A Prisma `where` fragment restricting visits to the visible sites.
 *
 * @returns `{}` for all sites, else `{ siteId: { in: [...] } }`.
 */
export function siteWhere(): { siteId?: { in: string[] } } {
  const sites = visibleSiteIds();
  return sites === null ? {} : { siteId: { in: sites } };
}
