/**
 * @file config.module.ts
 * @module config
 *
 * Config Core (SYSTEM_DESIGN §5, ADR-032): the registry resolver, override administration,
 * snapshot and rule tester. Global, because nearly every feature module reads settings through
 * {@link ConfigService} and config-studio writes through {@link ConfigChangeService}.
 */
import { Global, Module } from '@nestjs/common';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { ConfigCache } from './config-cache.js';
import { ConfigChangeService } from './config-change.service.js';
import { ConfigCrypto } from './config-crypto.js';
import { AdminConfigController, ConfigSnapshotController, RulesController } from './config.controller.js';
import { ConfigService } from './config.service.js';

/** Config Core module. */
@Global()
@Module({
  controllers: [ConfigSnapshotController, AdminConfigController, RulesController],
  providers: [
    ConfigCache,
    ConfigChangeService,
    ConfigService,
    {
      provide: ConfigCrypto,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => new ConfigCrypto(env.CONFIG_ENCRYPTION_KEY),
    },
  ],
  exports: [ConfigService, ConfigChangeService, ConfigCache, ConfigCrypto],
})
export class ConfigModule {}
