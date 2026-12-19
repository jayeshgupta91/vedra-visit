/**
 * @file auth.module.ts
 * @module auth
 *
 * Authentication and authorisation:
 *   - the auth endpoints (login, refresh, logout) with their rate limit;
 *   - the GLOBAL guards, in this order (APP_GUARD providers run in registration order):
 *       1. ApiIpRateLimitGuard: general per-IP limit, before any token check (A1, ADR-045);
 *       2. JwtAuthGuard: who are you (`@Public()` opts out);
 *       3. ApiUserRateLimitGuard: general per-user limit (A1);
 *       4. PermissionGuard (`@RequirePermission`).
 *     So authentication always happens before the permission check.
 *
 * JWT: HS256 with JWT_ACCESS_SECRET, 15-minute lifetime, fixed issuer/audience; verification
 * only accepts HS256 (no `alg: none`/algorithm confusion).
 */
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { UsersModule } from '../users/users.module.js';
import {
  ApiIpRateLimitGuard,
  ApiRateLimiter,
  ApiUserRateLimitGuard,
  apiRateLimitOptionsProvider,
} from './api-rate-limit.guard.js';
import { AuthOriginGuard } from './auth-origin.guard.js';
import { AuthThrottlerGuard } from './auth-throttler.guard.js';
import { authThrottlerOptions } from './auth-throttlers.js';
import { ACCESS_TOKEN_TTL_SECONDS, JWT_AUDIENCE, JWT_ISSUER } from './auth.constants.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { PasswordHasher, RefreshTokenCrypto } from './credentials.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';

/** Sessions, global authentication and permission guards. */
@Module({
  imports: [
    UsersModule,
    JwtModule.registerAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({
        secret: env.JWT_ACCESS_SECRET,
        signOptions: {
          algorithm: 'HS256',
          expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
        verifyOptions: { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE },
      }),
    }),
    // Login (per IP and per account), refresh and logout limits (A5), in a bounded in-memory
    // storage: one API process (PM2 fork mode, §12). A cluster would need shared storage.
    ThrottlerModule.forRoot(authThrottlerOptions()),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordHasher,
    RefreshTokenCrypto,
    AuthThrottlerGuard,
    AuthOriginGuard,
    apiRateLimitOptionsProvider,
    ApiRateLimiter,
    { provide: APP_GUARD, useClass: ApiIpRateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ApiUserRateLimitGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
  // Exported for people administration (ADR-025): the same argon2id parameters for new
  // secrets, and session revocation on password reset and deactivation.
  exports: [AuthService, PasswordHasher],
})
export class AuthModule {}
