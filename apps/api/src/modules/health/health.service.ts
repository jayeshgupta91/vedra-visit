/**
 * @file health.service.ts
 * @module health
 *
 * Liveness + database readiness for `GET /api/v1/health` (ROADMAP §3.1). The DB check is a
 * trivial `SELECT 1` with a short timeout, so a hung database makes the probe answer "error"
 * quickly instead of hanging the uptime monitor. It touches no tenant tables, so no tenant
 * scoping or audit applies.
 */
import { Injectable, Logger } from '@nestjs/common';
import type { HealthResponse } from '@entrygate/shared';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** How long the DB probe may take before it counts as down. */
const DB_PROBE_TIMEOUT_MS = 2_000;

/** Checks that the API and its database respond. */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /**
   * @param prisma - Database client used for the probe query.
   */
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs the health probe.
   *
   * @returns `{ status: 'ok', db: 'ok' }` when the database answers in time, otherwise
   *          `{ status: 'error', db: 'error' }`. Never throws.
   */
  async check(): Promise<HealthResponse> {
    const dbOk = await this.probeDatabase();
    return dbOk ? { status: 'ok', db: 'ok' } : { status: 'error', db: 'error' };
  }

  private async probeDatabase(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('DB probe timed out')), DB_PROBE_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.prisma.$queryRaw`SELECT 1`, timeout]);
      return true;
    } catch (err) {
      // Log the reason (it may be a password or network problem) but keep the response generic.
      this.logger.warn(`Database health probe failed: ${(err as Error).message}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
