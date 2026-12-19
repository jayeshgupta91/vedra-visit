/**
 * @file health.controller.ts
 * @module health
 *
 * `GET /api/v1/health`: public, unauthenticated probe for uptime monitors and the web app's
 * offline banner. Returns 200 when healthy and 503 when the database is unreachable, so load
 * balancers and PM2 health checks can act on the status code alone.
 */
import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { HealthResponse } from '@entrygate/shared';
import { Public, SkipApiRateLimit } from '../../common/auth/auth.decorators.js';
import { HealthService } from './health.service.js';

/**
 * Health endpoint. Public by design (no access token, no permission). Exempt from the general
 * API rate limit: monitors and the web app's offline banner poll it, and it reads no data.
 */
@Controller('health')
@Public()
@SkipApiRateLimit()
export class HealthController {
  /**
   * @param health - Performs the actual checks.
   */
  constructor(private readonly health: HealthService) {}

  /**
   * @returns `{ status, db }`; HTTP 503 when not ok.
   */
  @Get()
  async get(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const result = await this.health.check();
    if (result.status !== 'ok') res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return result;
  }
}
