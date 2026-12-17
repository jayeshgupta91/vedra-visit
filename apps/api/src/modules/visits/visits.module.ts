/**
 * @file visits.module.ts
 * @module visits
 *
 * Visit lifecycle (check-in, approval, override, check-out) and the gate lists. Approvals live
 * here too in the demo track: they are one step of the visit state machine (single-step host
 * approval, DEMO_PLAN §5); the multi-step approval engine of ROADMAP step 4 gets its own module.
 */
import { Module } from '@nestjs/common';
import { VisitorsModule } from '../visitors/visitors.module.js';
import { ApprovalsController, VisitsController } from './visits.controller.js';
import { VisitsService } from './visits.service.js';

/** Visits + approvals module. */
@Module({
  imports: [VisitorsModule],
  controllers: [VisitsController, ApprovalsController],
  providers: [VisitsService],
  exports: [VisitsService],
})
export class VisitsModule {}
