/**
 * @file bundles.controller.ts
 * @module bundles
 *
 * Config export / import and preset routes (contracts/bundles.ts, ADR-034). All config.manage.
 *
 *   GET  /admin/config/export          → ConfigBundle               CONFIG.BUNDLE_EXPORTED
 *   POST /admin/config/import          { bundle, dryRun = true }    CONFIG.BUNDLE_IMPORTED (when applied)
 *   GET  /admin/presets                → { items: PresetSummary[] }
 *   POST /admin/presets/:code/apply    { dryRun = true }            CONFIG.PRESET_APPLIED (when applied)
 *
 * Import and apply answer 200 in both modes: a dry run changes nothing, and an apply whose
 * plan is all UNCHANGED writes nothing either (no audit record, nothing happened).
 */
import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type BundleImportResult,
  BundleImportSchema,
  type ConfigBundle,
  PresetApplySchema,
  type PresetSummary,
} from '@entrygate/shared';
import { z } from 'zod';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { BundlesService } from './bundles.service.js';

/** Import body. */
class BundleImportDto extends createZodDto(BundleImportSchema) {}
/** Preset apply body. */
class PresetApplyDto extends createZodDto(PresetApplySchema) {}


/** Export / import. */
@Controller('admin/config')
@RequirePermission('config.manage')
export class ConfigBundleController {
  /** @param bundles - Service. */
  constructor(private readonly bundles: BundlesService) {}

  /** @returns The tenant's portable configuration. */
  @Get('export')
  exportBundle(): Promise<ConfigBundle> {
    return this.bundles.exportBundle();
  }

  /** @returns The plan (dry run) or what was applied. */
  @Post('import')
  @HttpCode(200)
  importBundle(@Body() body: BundleImportDto): Promise<BundleImportResult> {
    return this.bundles.importBundle(body.bundle, body.dryRun);
  }
}

/** Industry presets. */
@Controller('admin/presets')
@RequirePermission('config.manage')
export class PresetsController {
  /** @param bundles - Service. */
  constructor(private readonly bundles: BundlesService) {}

  /** @returns The built-in presets. */
  @Get()
  list(): { items: PresetSummary[] } {
    return { items: this.bundles.listPresets() };
  }

  /** @returns The plan (dry run) or what was applied. */
  @Post(':code/apply')
  @HttpCode(200)
  apply(@Param('code', new ZodValidationPipe(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/))) code: string, @Body() body: PresetApplyDto): Promise<BundleImportResult> {
    return this.bundles.applyPreset(code, body.dryRun);
  }
}
