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
}

/** The transaction client of `TenantPrismaService.client.$transaction(async (tx) => …)`. */
export type TenantTx = Parameters<Parameters<TenantScopedClient['$transaction']>[0]>[0];
