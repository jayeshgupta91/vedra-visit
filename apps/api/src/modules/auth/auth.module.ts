/**
 * @file auth.module.ts
 * @module auth
 *
 * Authentication and authorisation:
 *   - the auth endpoints (login, PIN login, refresh, logout) with their rate limit;
 *   - the two GLOBAL guards, in this order: JwtAuthGuard (who are you; `@Public()` opts out)
 *     then PermissionGuard (`@RequirePermission`). APP_GUARD providers run in registration
 *     order, so authentication always happens before the permission check.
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
import { AuthThrottlerGuard } from './auth-throttler.guard.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_RATE_LIMIT,
  JWT_AUDIENCE,
  JWT_ISSUER,
} from './auth.constants.js';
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
    // In-memory storage: one API process (PM2 fork mode, §12). A cluster would need shared storage.
    ThrottlerModule.forRoot({
      throttlers: [
        { name: AUTH_RATE_LIMIT.name, ttl: AUTH_RATE_LIMIT.ttlMs, limit: AUTH_RATE_LIMIT.limit },
      ],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordHasher,
    RefreshTokenCrypto,
    AuthThrottlerGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
  // Exported for people administration (ADR-025): the same argon2id parameters for new
  // secrets, and session revocation on password/PIN reset and deactivation.
  exports: [AuthService, PasswordHasher],
})
export class AuthModule {}
