/**
 * @file visitors.module.ts
 * @module visitors
 *
 * Visitor lookup and watchlist matching (used by the visits module at check-in).
 */
import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { VisitorsController } from './visitors.controller.js';
import { VisitorsService } from './visitors.service.js';

/** Visitors module. */
@Module({
  imports: [SettingsModule],
  controllers: [VisitorsController],
  providers: [VisitorsService],
  exports: [VisitorsService],
})
export class VisitorsModule {}
