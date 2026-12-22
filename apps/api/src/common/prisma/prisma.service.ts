/**
 * @file prisma.service.ts
 * @module common/prisma
 *
 * The single Prisma client of the API. It connects as the least-privilege `entrygate_app` role
 * (DATABASE_URL, ADR-009) through the node-postgres driver adapter (`@prisma/adapter-pg`), so the
 * process holds one small pg pool and no separate query-engine binary. The adapter is wrapped so
 * each transaction sends its statements one at a time (serial-transactions.ts, ADR-060).
 *
 * Feature code must not use this client directly for tenant data: use TenantPrismaService
 * (tenant-scope.ts), which forces `tenant_id` from the RequestContext, and write audit rows with
 * AuditService in the same transaction (CLAUDE.md rules 3–4). Direct use is reserved for
 * deliberate cross-tenant lookups (login, refresh by token hash, boot) and the audit tables.
 */
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';
import { APP_ENV, type AppEnv } from '../config/env.js';
import { withSerialTransactions } from './serial-transactions.js';

/** Injectable Prisma client bound to the runtime database role. */
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  private readonly logger = new Logger(PrismaService.name);

  /**
   * @param env - Validated environment; uses DATABASE_URL and DB_POOL_MAX.
   */
  constructor(@Inject(APP_ENV) env: AppEnv) {
    // No eager $connect(): the pool connects on first use, so the API still starts (and
    // /health reports `db: "error"`) when Postgres is temporarily down.
    super({
      adapter: withSerialTransactions(
        new PrismaPg({
          connectionString: env.DATABASE_URL,
          max: env.DB_POOL_MAX,
          // Every session runs in UTC (ADR-018). The Prisma 7 pg adapter parses `timestamptz`
          // text without its UTC offset, so with the server's default zone (Asia/Calcutta on the
          // dev machine) every Date read was shifted by +05:30. UTC sessions make the text offset
          // +00 and also match CONVENTIONS §2 ("store UTC").
          options: '-c TimeZone=UTC',
        }),
      ),
    });
  }

  /**
   * Closes the pool on shutdown (enableShutdownHooks), so PM2 restarts don't leave idle
   * connections behind on the shared Postgres server. `onApplicationShutdown` is the last Nest
   * hook, so AuditService can still flush its queued access records in `onModuleDestroy`.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Database pool closed');
  }
}
