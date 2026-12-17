/**
 * @file settings.controller.ts
 * @module settings
 *
 *   GET /settings/visitor-identifier         any signed-in user (the guard's first screen)
 *   PUT /admin/settings/visitor-identifier   config.manage; audited CONFIG.VISITOR_IDENTIFIER_CHANGED
 * Contract: packages/shared/src/contracts/visitor-identifier.ts (ADR-024).
 */
import { Body, Controller, Get, Put } from '@nestjs/common';
import { type VisitorIdentifierConfig, VisitorIdentifierConfigSchema } from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { SettingsService } from './settings.service.js';

/** Body of the identifier update. */
class VisitorIdentifierDto extends createZodDto(VisitorIdentifierConfigSchema) {}

/** Settings readable by every signed-in user. */
@Controller('settings')
export class SettingsController {
  /** @param settings - Service. */
  constructor(private readonly settings: SettingsService) {}

  /** @returns The tenant's visitor identifier setting (default: mobile). */
  @Get('visitor-identifier')
  visitorIdentifier(): Promise<VisitorIdentifierConfig> {
    return this.settings.visitorIdentifier();
  }
}

/** Settings administration. */
@Controller('admin/settings')
@RequirePermission('config.manage')
export class AdminSettingsController {
  /** @param settings - Service. */
  constructor(private readonly settings: SettingsService) {}

  /**
   * @param body - New setting.
   * @returns The stored setting. 409 SETTING_UNCHANGED when identical.
   */
  @Put('visitor-identifier')
  update(@Body() body: VisitorIdentifierDto): Promise<VisitorIdentifierConfig> {
    return this.settings.updateVisitorIdentifier(body);
  }
}
