/**
 * @file settings.module.ts
 * @module settings
 *
 * Visitor identifier routes; the value lives in Config Core (`visitor.identifier`, ADR-032).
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
