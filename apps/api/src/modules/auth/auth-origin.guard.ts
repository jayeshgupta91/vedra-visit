/**
 * @file auth-origin.guard.ts
 * @module auth
 *
 * CSRF guard of the cookie-authenticated auth routes, `POST /auth/refresh` and `/auth/logout`
 * (SECURITY_PLAN A7, ADR-045). The refresh cookie is SameSite=Strict, but "same-site" includes
 * every `*.vedratech.com` subdomain: a compromised sibling site could make the browser send the
 * cookie and rotate or end the session (CORS stops it reading the answer, not the side effect).
 *
 * A browser request is accepted when `Sec-Fetch-Site: same-origin`, or its `Origin` is exactly
 * WEB_ORIGIN, or (outside production only) its Origin's host is the request's own host, so the
 * Vite dev server on a LAN address keeps working. A request with neither header is not from a
 * browser page (curl, tests, monitors): no cookie can be abused cross-site, so it is accepted.
 * Anything else is `403 FORBIDDEN_ORIGIN`, audited as `SECURITY.PERMISSION_DENIED`
 * (`meta.reason = FORBIDDEN_ORIGIN`, the handler and the refused origin; no personal data) in the
 * tenant of the cookie's session, at most once per client IP per 10 minutes.
 */
import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Outcome, REFRESH_COOKIE_NAME } from '@entrygate/shared';
import type { Request } from 'express';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { BoundedDedupe } from '../../common/rate-limit/bounded-dedupe.js';
import { AuditService } from '../audit/audit.service.js';
import { RefreshTokenCrypto } from './credentials.js';

/** One audit row per client IP per this window. */
const AUDIT_DEDUPE_MS = 10 * 60_000;

/**
 * Decides whether a request to a cookie-authenticated route comes from our own web app.
 * Pure (headers in, decision out), so it is unit-tested without HTTP.
 *
 * @param headers.origin  - `Origin` header, if any.
 * @param headers.site    - `Sec-Fetch-Site` header, if any.
 * @param headers.host    - The request's own host (with port), for the development rule.
 * @param webOrigin       - WEB_ORIGIN (the only allowed browser origin).
 * @param production      - NODE_ENV is production (no same-host fallback).
 * @returns true when the request may proceed.
 */
export function isAllowedOrigin(
  headers: { origin?: string; site?: string; host?: string },
  webOrigin: string,
  production: boolean,
): boolean {
  const { origin, site, host } = headers;
  if (site === 'same-origin') return true;
  if (!origin) return !site;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin === new URL(webOrigin).origin) return true;
  // Development: the Vite proxy serves the app and the API from one origin that is not
  // necessarily WEB_ORIGIN (e.g. a LAN address over plain http, where browsers send no
  // Sec-Fetch-Site). Never in production: there WEB_ORIGIN is the only origin.
  return !production && !!host && parsed.host === host;
}

/** Refuses cross-site requests to refresh/logout (A7). */
@Injectable()
export class AuthOriginGuard implements CanActivate {
  private readonly log = new Logger(AuthOriginGuard.name);
  private readonly audited = new BoundedDedupe();

  /**
   * @param env    - WEB_ORIGIN and NODE_ENV.
   * @param audit  - Records the refusal.
   * @param prisma - Base client: finds the session's tenant from the cookie.
   * @param tokens - Hashes the refresh cookie.
   */
  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    private readonly tokens: RefreshTokenCrypto,
  ) {}

  /**
   * @param context - Execution context (HTTP).
   * @returns true for our own web app or a non-browser client.
   * @throws AppException 403 FORBIDDEN_ORIGIN otherwise.
   * @sideeffect Audit `SECURITY.PERMISSION_DENIED` (once per IP per 10 minutes).
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const header = (name: string): string | undefined => {
      const value = req.headers[name];
      return typeof value === 'string' && value.length > 0 ? value : undefined;
    };
    const origin = header('origin');
    const allowed = isAllowedOrigin(
      { origin, site: header('sec-fetch-site'), host: req.host },
      this.env.WEB_ORIGIN,
      this.env.NODE_ENV === 'production',
    );
    if (allowed) return true;

    const now = Date.now();
    if (this.audited.shouldRecord(`ip:${req.ip ?? 'unknown'}`, AUDIT_DEDUPE_MS, now)) {
      const handler = `${context.getClass().name}.${context.getHandler().name}`;
      try {
        const tenantId = await this.cookieTenant(req);
        if (tenantId) {
          await this.audit.recordOutcome({
            tenantId,
            action: 'SECURITY.PERMISSION_DENIED',
            outcome: Outcome.DENIED,
            meta: { reason: 'FORBIDDEN_ORIGIN', handler, origin: (origin ?? 'none').slice(0, 200) },
          });
        } else {
          this.log.warn(`Refused a cross-site ${handler} (no session cookie)`);
        }
      } catch (err) {
        // The 403 must still be sent even if auditing fails.
        this.log.error(`Could not audit a refused origin: ${(err as Error).message}`);
      }
    }
    throw new AppException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN_ORIGIN',
      'This request did not come from the Vedra Visit app.',
    );
  }

  /** Tenant of the session named by the refresh cookie (cross-tenant lookup by hash, by design). */
  private async cookieTenant(req: Request): Promise<string | null> {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const raw = cookies?.[REFRESH_COOKIE_NAME];
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) return null;
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hash(raw) },
      select: { tenantId: true },
    });
    return token?.tenantId ?? null;
  }
}
