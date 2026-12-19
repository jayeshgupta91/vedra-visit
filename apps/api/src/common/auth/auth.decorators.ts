/**
 * @file auth.decorators.ts
 * @module common/auth
 *
 * Route decorators read by the global guards (modules/auth):
 *   - `@Public()` opts a route out of the global JWT guard (login, refresh, health).
 *     Everything else requires a valid access token by default, so a new route is never
 *     accidentally open.
 *   - `@RequirePermission('visit.checkin', …)` makes PermissionGuard require ALL listed
 *     permissions from the catalogue (packages/shared/src/config/permissions.ts); a typo is a
 *     compile error because the parameter type is the catalogue's `Permission` union.
 *   - `@RequireAnyPermission('visit.view', 'approval.decide')` requires AT LEAST ONE of them
 *     (e.g. a photo that both guards and the approving host may see).
 *   - `@SkipApiRateLimit()` exempts a cheap probe (`GET /health`) from the general per-IP and
 *     per-user rate limit (ApiRateLimiter, SECURITY_PLAN A1).
 */
import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@entrygate/shared';

/** Metadata key set by {@link Public}. */
export const IS_PUBLIC_KEY = 'eg:isPublic';
/** Metadata key set by {@link SkipApiRateLimit}. */
export const SKIP_API_RATE_LIMIT_KEY = 'eg:skipApiRateLimit';
/** Metadata key set by {@link RequirePermission}. */
export const REQUIRED_PERMISSIONS_KEY = 'eg:requiredPermissions';
/** Metadata key set by {@link RequireAnyPermission}. */
export const ANY_PERMISSIONS_KEY = 'eg:anyPermissions';

/**
 * Marks a route (or controller) as reachable without an access token.
 *
 * @returns A method/class decorator.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Exempts a route (or controller) from the general per-IP / per-user API rate limit
 * (SECURITY_PLAN A1). Only for cheap probes that monitors call often (`GET /health`); never
 * for a route that reads personal data or writes anything.
 *
 * @returns A method/class decorator.
 */
export const SkipApiRateLimit = (): MethodDecorator & ClassDecorator =>
  SetMetadata(SKIP_API_RATE_LIMIT_KEY, true);

/**
 * Requires the current user to hold every listed permission. A refusal answers
 * 403 FORBIDDEN and is audited as `SECURITY.PERMISSION_DENIED` (outcome DENIED).
 *
 * @param permissions - One or more catalogue permission codes.
 * @returns A method/class decorator.
 */
export const RequirePermission = (
  ...permissions: [Permission, ...Permission[]]
): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

/**
 * Requires the current user to hold AT LEAST ONE of the listed permissions. Refusals are
 * answered and audited like {@link RequirePermission}.
 *
 * @param permissions - Two or more catalogue permission codes.
 * @returns A method/class decorator.
 */
export const RequireAnyPermission = (
  ...permissions: [Permission, Permission, ...Permission[]]
): MethodDecorator & ClassDecorator => SetMetadata(ANY_PERMISSIONS_KEY, permissions);
