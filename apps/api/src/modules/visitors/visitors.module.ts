/**
 * @file visitors.module.ts
 * @module visitors
 *
 * Visitor lookup and watchlist matching (used by the visits module at check-in). Imports
 * InvitesModule so the lookup can offer today's invite for the typed number (ADR-056);
 * InvitesModule imports nothing of ours, so there is no cycle. FilesModule: the lookup lets the
 * guard open the found visitor's photo (PhotoGrants).
 */
import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { InvitesModule } from '../invites/invites.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { VisitorsController } from './visitors.controller.js';
import { VisitorsService } from './visitors.service.js';

/** Visitors module. */
@Module({
  imports: [SettingsModule, InvitesModule, FilesModule],
  controllers: [VisitorsController],
  providers: [VisitorsService],
  exports: [VisitorsService],
})
export class VisitorsModule {}
