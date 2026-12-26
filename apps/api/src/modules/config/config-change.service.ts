/**
 * @file config-change.service.ts
 * @module config
 *
 * The one way configuration is written (SYSTEM_DESIGN §5.1.4, §5.9; ADR-032). A config write
 * runs inside {@link ConfigChangeService.apply}, which gives the caller:
 *   - the tenant-scoped transaction client (for its own rows and its CONFIG audit record, which
 *     the caller writes with `AuditService.record(tx, …)`, CLAUDE.md rule 3);
 *   - `change.history(…)`: appends the `config_history` row (append-only table) in the SAME
 *     transaction, with the actor and request id from the RequestContext;
 *   - `change.bump(siteId?)`: marks that the tenant's `config_version` must go up (done once, at
 *     the end of the transaction), so snapshot ETags change.
 * After the commit, a bumped tenant's config cache is dropped and SSE `config.changed` is sent.
 * A rolled-back transaction leaves no history, no version bump and no event.
 */
import { Injectable } from '@nestjs/common';
import type { ConfigHistoryAction, ConfigHistoryEntity, ConfigScopeType } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import {
  TenantPrismaService,
  type TenantTx,
} from '../../common/prisma/tenant-prisma.service.js';
import { EventsHub } from '../events/events-hub.service.js';
import { ConfigCache } from './config-cache.js';

/** Marker stored instead of a secret in history (ADR-029). */
export const ENCRYPTED_MARKER = Object.freeze({ encrypted: true });

/** One config_history row to append. */
export interface HistoryInput {
  entity: ConfigHistoryEntity;
  entityId: string;
  /** The entity's version AFTER the change (≥ 0). */
  version: number;
  action: ConfigHistoryAction;
  /** Full JSON before / after (null on create / delete). Never a secret. */
  before?: unknown;
  after?: unknown;
  /** ConfigEntry rows only. */
  configKey?: string;
  scopeType?: ConfigScopeType;
  scopeId?: string;
  reason?: string | null;
  rollbackOfId?: string | null;
}

/** JSON column value: SQL NULL for null/undefined, else a plain JSON copy. */
export function jsonColumn(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === null || value === undefined) return Prisma.DbNull;
  // Round-trip drops undefined members and Dates become ISO strings, as jsonb would store them.
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

/** Handle given to the work function of {@link ConfigChangeService.apply}. */
export interface ConfigChange {
  /** The tenant of the change. */
  readonly tenantId: string;
  /**
   * Appends a history row in the transaction.
   * @returns The new row's id.
   */
  history(input: HistoryInput): Promise<string>;
  /**
   * Bumps the tenant config version at the end of the transaction and sends `config.changed`
   * after the commit.
   * @param siteId - The only site affected (site/gate overrides), or null/omitted for all.
   */
  bump(siteId?: string | null): void;
}

/** Runs config writes with history, version bump, cache invalidation and SSE. */
@Injectable()
export class ConfigChangeService {
  /**
   * @param db     - Tenant-scoped client.
   * @param cache  - Config cache to invalidate after commit.
   * @param events - SSE hub.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly cache: ConfigCache,
    private readonly events: EventsHub,
  ) {}

  /**
   * Runs `work` in one transaction (READ COMMITTED, required by AuditService).
   *
   * @param work - Does the writes, `change.history(…)`, the audit record and `change.bump()`.
   * @param options - Longer transaction limits for a big change (a configuration import).
   * @returns What `work` returns.
   * @sideeffect After commit: cache invalidation + SSE `config.changed` when bumped.
   */
  async apply<T>(
    work: (tx: TenantTx, change: ConfigChange) => Promise<T>,
    options: { timeout?: number; maxWait?: number } = {},
  ): Promise<T> {
    const tenantId = RequestContext.requireTenantId();
    let bumped = false;
    // Several bumps in one change: one site only if every bump named the same site.
    let siteId: string | null | undefined;
    let version = 0;
    const result = await this.db.client.$transaction(async (tx) => {
      const change: ConfigChange = {
        tenantId,
        history: (input) => this.writeHistory(tx, tenantId, input),
        bump: (site) => {
          const s = site ?? null;
          siteId = !bumped ? s : siteId === s ? s : null;
          bumped = true;
        },
      };
      const out = await work(tx, change);
      if (bumped) {
        const row = await tx.tenant.update({
          where: { id: tenantId },
          data: { configVersion: { increment: 1 } },
          select: { configVersion: true },
        });
        version = row.configVersion;
      }
      return out;
    }, options);
    if (bumped) {
      this.cache.invalidate(tenantId);
      this.events.configChanged(tenantId, version, siteId ?? null);
    }
    return result;
  }

  private async writeHistory(tx: TenantTx, tenantId: string, input: HistoryInput): Promise<string> {
    const ctx = RequestContext.get();
    const id = uuidv7();
    await tx.configHistory.create({
      data: {
        id,
        tenantId,
        entity: input.entity,
        entityId: input.entityId,
        configKey: input.configKey ?? null,
        scopeType: input.scopeType ?? null,
        scopeId: input.scopeId ?? null,
        version: input.version,
        action: input.action,
        before: jsonColumn(input.before),
        after: jsonColumn(input.after),
        changedBy: ctx.principal?.userId ?? null,
        changedByName: ctx.actor.name,
        reason: input.reason ?? null,
        requestId: ctx.requestId,
        rollbackOfId: input.rollbackOfId ?? null,
      },
    });
    return id;
  }
}
