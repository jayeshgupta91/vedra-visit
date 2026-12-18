/**
 * @file approval-policies.module.ts
 * @module approval-policies
 *
 * Approval policy administration (ROADMAP Step 5, ADR-034). Running chains is the visits
 * module's job; this module only writes policy definitions and visitor-type links. Exports the
 * service so the config bundle importer can reuse its snapshot helpers.
 */
import { Module } from '@nestjs/common';
import { ApprovalPoliciesController, VisitorTypePolicyController } from './approval-policies.controller.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

/** Approval policy admin module. */
@Module({
  controllers: [ApprovalPoliciesController, VisitorTypePolicyController],
  providers: [ApprovalPoliciesService],
  exports: [ApprovalPoliciesService],
})
export class ApprovalPoliciesModule {}
