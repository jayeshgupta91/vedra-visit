/**
 * @file tenant-prisma.service.ts
 * @module common/prisma
 *
 * Injectable holder of the tenant-scoped Prisma client (see tenant-scope.ts). Feature services
 * inject this instead of PrismaService for tenant data, so every query carries the tenant of
 * the current RequestContext (CLAUDE.md rule 4). PrismaService stays available for the few
 * deliberate cross-tenant lookups (login by email, refresh token by hash, boot tasks); each such
 * use must carry a comment saying why it is safe.
 */
import { Injectable } from '@nestjs/common';
import { RequestContext } from '../context/request-context.js';
import { PrismaService } from './prisma.service.js';
import { retryOnConflict } from './retry-transaction.js';
import { type TenantScopedClient, createTenantScopedClient } from './tenant-scope.js';

/** Provides `client`: the Prisma client scoped to `RequestContext.requireTenantId()`. */
@Injectable()
export class TenantPrismaService {
  /** Tenant-scoped client. Throws MissingContextError when used without a tenant in context. */
  readonly client: TenantScopedClient;

  /**
   * @param prisma - The shared base client (one pool for the whole process).
   */
  constructor(prisma: PrismaService) {
    this.client = createTenantScopedClient(prisma, () => RequestContext.requireTenantId());
  }

  /**
   * Runs a write transaction and repeats it (at most three attempts) when PostgreSQL cancels it
   * because of a deadlock or serialization failure. See retry-transaction.ts: `run` must be safe
   * to run twice, i.e. only database work, and it resets whatever it hands to the code after it.
   *
   * @param run - The transaction body.
   * @returns What `run` returned in the attempt that committed.
   */
  write<T>(run: (tx: TenantTx) => Promise<T>): Promise<T> {
    return retryOnConflict(() => this.client.$transaction(run));
  }
}

/** The transaction client of `TenantPrismaService.client.$transaction(async (tx) => …)`. */
export type TenantTx = Parameters<Parameters<TenantScopedClient['$transaction']>[0]>[0];
