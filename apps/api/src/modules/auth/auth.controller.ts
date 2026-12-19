/**
 * @file auth.controller.ts
 * @module auth
 *
 * Session endpoints (ROADMAP §3.1, ADR-041), all public (no access token) and rate-limited
 * (AuthThrottlerGuard → 429 RATE_LIMITED: login per IP and per account, refresh and logout per
 * IP, auth-throttlers.ts). PIN login (`/auth/pin-login`) was removed:
 *   POST /api/v1/auth/login       { login, password, tenantSlug? } → 200 AuthTokenResponse
 *                                 (login = email or mobile number)
 *   POST /api/v1/auth/refresh     (cookie eg_refresh)               → 200 AuthTokenResponse
 *   POST /api/v1/auth/logout      (cookie eg_refresh)               → 204, cookie cleared
 *
 * The refresh token travels only in the httpOnly `eg_refresh` cookie (SameSite=Strict, path
 * /api/v1/auth, Secure except plain-http development), never in a response body.
 */
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { type AuthTokenResponse, LoginRequestSchema, REFRESH_COOKIE_NAME } from '@entrygate/shared';
import { API_PREFIX } from '../../app.setup.js';
import { Public } from '../../common/auth/auth.decorators.js';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { AppException } from '../../common/errors/app.exception.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { AuthOriginGuard } from './auth-origin.guard.js';
import { AuthThrottlerGuard } from './auth-throttler.guard.js';
import { AuthService, type IssuedSession } from './auth.service.js';

/** Body of `POST /auth/login`. */
class LoginDto extends createZodDto(LoginRequestSchema) {}

/** The cookie is only sent to the auth routes, never to the rest of the API. */
const REFRESH_COOKIE_PATH = `/${API_PREFIX}/auth`;

/**
 * Reads the refresh cookie (set by cookie-parser).
 *
 * @param req - Express request.
 * @returns The raw token, or undefined.
 */
function readRefreshCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[REFRESH_COOKIE_NAME];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Login, refresh, logout. */
@Controller('auth')
@Public()
@UseGuards(AuthThrottlerGuard)
export class AuthController {
  /**
   * @param auth - Session logic.
   * @param env  - NODE_ENV decides the cookie's Secure flag.
   */
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** (Email or mobile) + password login. */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    return this.respond(await this.auth.passwordLogin(body), req, res);
  }

  /**
   * Rotates the refresh cookie and returns a new access token. Clears the cookie on a 401.
   * Only our own web app may call it (AuthOriginGuard: 403 FORBIDDEN_ORIGIN, A7).
   */
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthOriginGuard)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponse> {
    try {
      return this.respond(await this.auth.refresh(readRefreshCookie(req)), req, res);
    } catch (err) {
      // A dead session (401) must not leave a cookie that the app keeps retrying with. Any
      // other error (a DB blip, a 5xx) keeps the cookie: the session may be fine, and clearing
      // it would log out every device that refreshed during the outage.
      if (err instanceof AppException && err.getStatus() === 401) {
        res.clearCookie(REFRESH_COOKIE_NAME, this.cookieOptions(req));
      }
      throw err;
    }
  }

  /**
   * Revokes the session and clears the cookie. 204, or 403 FORBIDDEN_ORIGIN for a cross-site
   * request (AuthOriginGuard, A7).
   */
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthOriginGuard)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(readRefreshCookie(req));
    res.clearCookie(REFRESH_COOKIE_NAME, this.cookieOptions(req));
  }

  private respond(session: IssuedSession, req: Request, res: Response): AuthTokenResponse {
    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, {
      ...this.cookieOptions(req),
      expires: session.refreshExpiresAt,
    });
    // Tokens must never be cached by a browser or proxy.
    res.setHeader('Cache-Control', 'no-store');
    return session.response;
  }

  private cookieOptions(req: Request): CookieOptions {
    return {
      httpOnly: true,
      // Secure everywhere except plain-http local development (browsers drop Secure cookies
      // on http://localhost in some versions, which would make refresh impossible in dev).
      secure: this.env.NODE_ENV === 'production' || req.secure,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
    };
  }
}
