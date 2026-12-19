/**
 * @file common.module.ts
 * @module common
 *
 * Cross-cutting infrastructure every request goes through: the validated environment, the
 * database clients (base + tenant-scoped), the RequestContext middleware, the global Zod
 * validation pipe and the global error filter.
 * Registering the pipe and filter as APP_PIPE / APP_FILTER providers (instead of
 * `app.useGlobal*()` in main.ts) means they also apply in Nest testing modules.
 * The global guards (JWT, permissions) live in AuthModule; the login rate limit is the
 * AuthThrottlerGuard on the auth controller.
 */
import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { HeavyJobModule } from './concurrency/heavy-job.gate.js';
import { EnvModule } from './config/env.module.js';
import { requestContextMiddleware } from './context/request-context.middleware.js';
import { HttpErrorFilter } from './errors/http-error.filter.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ZodValidationPipe } from './validation/zod-validation.pipe.js';

/** Global infrastructure module; imported once by AppModule. */
@Module({
  // HeavyJobModule: the process-wide limit on exports/imports/verify (SECURITY_PLAN A4).
  imports: [EnvModule, PrismaModule, HeavyJobModule],
  providers: [
    // useValue, not useClass: the pipe's optional `schema` constructor argument is not a DI token.
    { provide: APP_PIPE, useValue: new ZodValidationPipe() },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
  ],
})
export class CommonModule implements NestModule {
  /**
   * Opens the RequestContext for every route. Module middleware runs after Nest's body
   * parser, which keeps the AsyncLocalStorage context intact (see the middleware's header).
   *
   * @param consumer - Nest middleware consumer.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(requestContextMiddleware)
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
