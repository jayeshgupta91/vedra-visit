/**
 * @file invites.module.ts
 * @module invites
 *
 * Pre-registration (Phase 2 Step 8, ADR-038): invite CRUD for hosts/admins, the guard's
 * expected list, the arrival checks and the INVITE_EXPIRY (no-show) job. VisitsModule imports
 * this module (for `GET /visits/expected` and the arrival on `POST /visits`); this module never
 * imports VisitsModule, so there is no cycle. Config, audit, events and the scheduler are global.
 */
import { Module } from '@nestjs/common';
import { InvitesController } from './invites.controller.js';
import { InvitesService } from './invites.service.js';

/** Invites module. */
@Module({
  controllers: [InvitesController],
  providers: [InvitesService],
  exports: [InvitesService],
})
export class InvitesModule {}
