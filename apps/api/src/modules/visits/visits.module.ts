/**
 * @file visits.module.ts
 * @module visits
 *
 * Visit lifecycle (check-in, approval, override, check-out, undo) and the gate lists. Approvals
 * live here: the chain (ApprovalChainService + the pure approval-engine) is a stage of the visit
 * state machine, so it shares the visit transaction and lock (ADR-034). Policy administration is
 * in the approval-policies module. Scheduler, notification router and events are global.
 */
import { Module } from '@nestjs/common';
import { ConfigStudioModule } from '../config-studio/config-studio.module.js';
import { InvitesModule } from '../invites/invites.module.js';
import { VisitorsModule } from '../visitors/visitors.module.js';
import { ApprovalChainService } from './approval-chain.service.js';
import { ApprovalsController, VisitsController } from './visits.controller.js';
import { VisitsService } from './visits.service.js';

/** Visits + approvals module. */
@Module({
  // ConfigStudioModule: the check-in flow resolver (ConfigService and EventsHub are global).
  // InvitesModule: the expected list and the arrival checks of invited visits (ADR-038).
  imports: [VisitorsModule, ConfigStudioModule, InvitesModule],
  controllers: [VisitsController, ApprovalsController],
  providers: [VisitsService, ApprovalChainService],
  exports: [VisitsService],
})
export class VisitsModule {}
