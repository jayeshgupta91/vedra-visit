/**
 * @file env.module.ts
 * @module common/config
 *
 * Global module that provides the validated environment (`APP_ENV`) to every provider, so
 * services inject `@Inject(APP_ENV) env: AppEnv` instead of reading `process.env`.
 */
import { Global, Module } from '@nestjs/common';
import { APP_ENV, loadEnv } from './env.js';

/** Provides {@link APP_ENV} application-wide. */
@Global()
@Module({
  providers: [{ provide: APP_ENV, useFactory: loadEnv }],
  exports: [APP_ENV],
})
export class EnvModule {}
