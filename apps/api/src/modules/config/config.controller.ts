/**
 * @file config.controller.ts
 * @module config
 *
 *   GET  /config/snapshot             any signed-in user   effective config for the caller (ETag)
 *   GET  /admin/config                config.manage        registry + effective values + overrides
 *   PUT  /admin/config/:key           config.manage        set an override   CONFIG.SETTING_CHANGED
 *   POST /admin/config/:key/reset     config.manage        remove override   CONFIG.SETTING_RESET
 *   GET  /admin/config/history        config.manage        config_history, newest first
 *   POST /admin/rules/test            config.manage        validate + evaluate a rule (no state)
 * `POST /admin/config/rollback` lives in the config-studio module (it restores flows, badges and
 * labels too). Contracts: packages/shared/src/contracts/config.ts and rules.ts (ADR-032).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  type ConfigAdminItem,
  type ConfigAdminList,
  ConfigAdminQuerySchema,
  type ConfigHistoryPage,
  ConfigHistoryQuerySchema,
  ConfigResetSchema,
  ConfigSetSchema,
  type RuleTestResponse,
  RuleTestRequestSchema,
  evaluateRule,
  ruleTruthy,
  validateRule,
} from '@entrygate/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { ConfigService } from './config.service.js';

/** Admin list query. */
class ConfigAdminQueryDto extends createZodDto(ConfigAdminQuerySchema) {}
/** Set body. */
class ConfigSetDto extends createZodDto(ConfigSetSchema) {}
/** Reset body. */
class ConfigResetDto extends createZodDto(ConfigResetSchema) {}
/** History query. */
class ConfigHistoryQueryDto extends createZodDto(ConfigHistoryQuerySchema) {}
/** Rule test body. */
class RuleTestDto extends createZodDto(RuleTestRequestSchema) {}

/** `:key` is a registry key shape; unknown keys are a 404 from the service. */
const KEY_PARAM_PIPE = new ZodValidationPipe(z.string().min(3).max(80));

/** Config snapshot for every signed-in client (web app boot + after `config.changed`). */
@Controller('config')
export class ConfigSnapshotController {
  /** @param config - Service. */
  constructor(private readonly config: ConfigService) {}

  /**
   * The caller's effective config. Sends 304 when `If-None-Match` equals the current ETag,
   * without building the snapshot.
   *
   * @param req - For `If-None-Match`.
   * @param res - Raw response (status 304 and headers).
   */
  @Get('snapshot')
  async snapshot(@Req() req: Request, @Res() res: Response): Promise<void> {
    const { etag, scope } = await this.config.snapshotEtag();
    // Private: the snapshot depends on the user's site and role; revalidate every time.
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', etag);
    const match = req.headers['if-none-match'];
    if (match && match.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
      res.status(304).end();
      return;
    }
    res.status(200).json(await this.config.snapshot(scope));
  }
}

/** Config administration (Config Studio "Settings" and "History"). */
@Controller('admin/config')
@RequirePermission('config.manage')
export class AdminConfigController {
  /** @param config - Service. */
  constructor(private readonly config: ConfigService) {}

  /**
   * @param query - Scope to compute effective values for.
   * @returns Every registry key; secrets shown as `{ isSet }`.
   */
  @Get()
  list(@Query() query: ConfigAdminQueryDto): Promise<ConfigAdminList> {
    return this.config.adminList(query);
  }

  /**
   * @param query - Filters + cursor.
   * @returns One page of config history.
   */
  @Get('history')
  history(@Query() query: ConfigHistoryQueryDto): Promise<ConfigHistoryPage> {
    return this.config.history(query);
  }

  /**
   * @param key  - Registry key.
   * @param body - Scope + value + reason.
   * @returns The key's admin item.
   */
  @Put(':key')
  set(@Param('key', KEY_PARAM_PIPE) key: string, @Body() body: ConfigSetDto): Promise<ConfigAdminItem> {
    return this.config.set(key, body);
  }

  /**
   * @param key  - Registry key.
   * @param body - Scope + reason.
   * @returns The key's admin item.
   */
  @Post(':key/reset')
  @HttpCode(200)
  reset(
    @Param('key', KEY_PARAM_PIPE) key: string,
    @Body() body: ConfigResetDto,
  ): Promise<ConfigAdminItem> {
    return this.config.reset(key, body);
  }
}

/** Rule tester (pure; not audited: no state change and no personal data read). */
@Controller('admin/rules')
@RequirePermission('config.manage')
export class RulesController {
  /**
   * Validates a rule against the whitelist and, when valid, evaluates it on the sample data.
   *
   * @param body - Rule, context, sample data.
   * @returns Issues or result.
   */
  @Post('test')
  @HttpCode(200)
  test(@Body() body: RuleTestDto): RuleTestResponse {
    const issues = validateRule(body.rule, { context: body.context, formKeys: body.formKeys });
    if (issues.length > 0) return { valid: false, issues, result: null, matches: null };
    try {
      const result = evaluateRule(body.rule, body.data);
      return { valid: true, issues: [], result: result ?? null, matches: ruleTruthy(result) };
    } catch (err) {
      return {
        valid: false,
        issues: [{ path: '', code: 'RULE_INVALID', message: (err as Error).message }],
        result: null,
        matches: null,
      };
    }
  }
}
