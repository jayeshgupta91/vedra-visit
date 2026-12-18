/**
 * @file config-studio.module.ts
 * @module config-studio
 *
 * Config Studio back end (ROADMAP Step 3, ADR-032): form drafts, check-in flows, badge
 * templates, lookups, label overrides and config rollback. Writes go through the global
 * ConfigChangeService (history + version bump + SSE). Exports the flow resolver for VisitsService.
 */
import { Module } from '@nestjs/common';
import { VisitorTypesModule } from '../visitor-types/visitor-types.module.js';
import { BadgeTemplatesService } from './badge-templates.service.js';
import { CheckinFlowsService } from './checkin-flows.service.js';
import {
  BadgeTemplateController,
  BadgeTemplatesAdminController,
  CheckinFlowController,
  CheckinFlowsAdminController,
  FormsAdminController,
  LabelsAdminController,
  LookupsAdminController,
  RollbackController,
} from './config-studio.controller.js';
import { FormsAdminService } from './forms-admin.service.js';
import { LabelsService } from './labels.service.js';
import { LookupsService } from './lookups.service.js';
import { RollbackService } from './rollback.service.js';

/** Config Studio module. */
@Module({
  imports: [VisitorTypesModule],
  controllers: [
    FormsAdminController,
    CheckinFlowsAdminController,
    CheckinFlowController,
    BadgeTemplatesAdminController,
    BadgeTemplateController,
    LookupsAdminController,
    LabelsAdminController,
    RollbackController,
  ],
  providers: [
    FormsAdminService,
    CheckinFlowsService,
    BadgeTemplatesService,
    LookupsService,
    LabelsService,
    RollbackService,
  ],
  exports: [CheckinFlowsService],
})
export class ConfigStudioModule {}
