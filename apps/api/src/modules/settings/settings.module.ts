/**
 * @file settings.module.ts
 * @module settings
 *
 * Tenant settings (visitor identifier) until Config Core replaces them in ROADMAP step 2.
 */
import { Module } from '@nestjs/common';
import { AdminSettingsController, SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

/** Settings module. */
@Module({
  controllers: [SettingsController, AdminSettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
