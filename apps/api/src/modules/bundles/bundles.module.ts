/**
 * @file bundles.module.ts
 * @module bundles
 *
 * Config export / import and industry presets (ROADMAP Step 7, ADR-034). Imports
 * VisitorTypesModule for publishing forms inside the import transaction.
 */
import { Module } from '@nestjs/common';
import { VisitorTypesModule } from '../visitor-types/visitor-types.module.js';
import { ConfigBundleController, PresetsController } from './bundles.controller.js';
import { BundlesService } from './bundles.service.js';

/** Bundles + presets module. */
@Module({
  imports: [VisitorTypesModule],
  controllers: [ConfigBundleController, PresetsController],
  providers: [BundlesService],
})
export class BundlesModule {}
