/**
 * @file config-cache.ts
 * @module config
 *
 * In-process cache of each tenant's config overrides (SYSTEM_DESIGN §5.9): one entry per tenant
 * holding its `config_entries` (plain values parsed with the registry schema; secrets still
 * encrypted), its role ids by code (ROLE scope) and its `config_version`.
 *
 * Invalidation: every config write goes through ConfigChangeService, which bumps the tenant's
 * `config_version` in the write transaction and calls {@link ConfigCache.invalidate} after the
 * commit. As a safety net for writes from elsewhere (seed, another process, manual SQL) a cached
 * tenant re-reads its version at most every {@link VERSION_CHECK_MS} and reloads when it moved.
 * One API process (2 GB server, no Redis), so no cross-process bus is needed (§12).
 *
 * Legacy fallback (ADR-024 → ADR-032): `visitor.identifier` used to live in
 * `tenants.settings.visitorIdentifier`. Until an admin saves it through Config Core, that value is
 * served as a synthetic TENANT override, so existing tenants keep their identifier without a data
 * migration. Saving or resetting the key removes the legacy copy (ConfigService).
 */
import { Injectable, Logger } from '@nestjs/common';
import { type ConfigScopeType, getConfigDefinition, isConfigKey } from '@entrygate/shared';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** How long a cached tenant is trusted before its config_version is re-read. */
export const VERSION_CHECK_MS = 5_000;

/** Registry keys that still have a legacy copy in `tenants.settings` (key → settings field). */
export const LEGACY_SETTINGS_FIELDS: Readonly<Record<string, string>> = {
  'visitor.identifier': 'visitorIdentifier',
};

/** One stored override, decoded for resolution. */
export interface StoredOverride {
  /** config_entries.id; null for a legacy (tenants.settings) value. */
  id: string | null;
  key: string;
  scopeType: ConfigScopeType;
  scopeId: string;
  /** Parsed plain value (undefined when encrypted). */
  value: unknown;
  /** Ciphertext for sensitive keys, else null. */
  enc: Uint8Array | null;
  version: number;
  updatedAt: Date;
  updatedBy: string | null;
  /** True for the synthetic legacy value. */
  legacy: boolean;
}

/** Cached state of one tenant. */
export interface TenantConfigState {
  tenantId: string;
  tenantName: string;
  version: number;
  checkedAt: number;
  byKey: Map<string, StoredOverride[]>;
  roleIdByCode: Map<string, string>;
}

/** Tenant-versioned cache of config overrides. */
@Injectable()
export class ConfigCache {
  private readonly logger = new Logger(ConfigCache.name);
  private readonly tenants = new Map<string, TenantConfigState>();
  /** In-flight loads, so concurrent requests of one tenant share one query. */
  private readonly loading = new Map<string, Promise<TenantConfigState>>();
  /**
   * Bumped by every invalidation. A load that started before an invalidation (it may have read
   * pre-commit data) returns its result to its callers but does not store it.
   */
  private readonly generation = new Map<string, number>();

  /**
   * @param prisma - Base client. Deliberate exception to tenant scoping (CLAUDE.md rule 4):
   *                 the cache is keyed by tenant and must work before a RequestContext has a
   *                 tenant (login lockout) and from the SSE hub; every query below filters on
   *                 the explicit `tenantId` argument and only reads.
   */
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The cached state of a tenant, loading or refreshing it when needed.
   *
   * @param tenantId - Tenant.
   * @returns Overrides by key, roles, version.
   */
  async get(tenantId: string): Promise<TenantConfigState> {
    const id = tenantId.toLowerCase();
    const cached = this.tenants.get(id);
    if (cached && Date.now() - cached.checkedAt < VERSION_CHECK_MS) return cached;
    if (cached) {
      const row = await this.prisma.tenant.findUnique({
        where: { id },
        select: { configVersion: true },
      });
      if (row && row.configVersion === cached.version) {
        cached.checkedAt = Date.now();
        return cached;
      }
    }
    const pending = this.loading.get(id);
    if (pending) return pending;
    const load: Promise<TenantConfigState> = this.load(id).finally(() => {
      if (this.loading.get(id) === load) this.loading.delete(id);
    });
    this.loading.set(id, load);
    return load;
  }

  /**
   * Drops a tenant's cached state (called after a config write commits).
   *
   * @param tenantId - Tenant.
   */
  invalidate(tenantId: string): void {
    const id = tenantId.toLowerCase();
    this.tenants.delete(id);
    this.loading.delete(id);
    this.generation.set(id, (this.generation.get(id) ?? 0) + 1);
  }

  private async load(tenantId: string): Promise<TenantConfigState> {
    const generation = this.generation.get(tenantId) ?? 0;
    const [tenant, entries, roles] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true, configVersion: true, settings: true },
      }),
      this.prisma.configEntry.findMany({ where: { tenantId } }),
      this.prisma.role.findMany({ where: { tenantId }, select: { id: true, code: true } }),
    ]);
    if (!tenant) throw new Error('Config cache: unknown tenant');
    const byKey = new Map<string, StoredOverride[]>();
    const add = (o: StoredOverride): void => {
      const list = byKey.get(o.key) ?? [];
      list.push(o);
      byKey.set(o.key, list);
    };
    for (const row of entries) {
      // Rows for keys removed from the registry are ignored (kept in the DB for history).
      if (!isConfigKey(row.key)) continue;
      const def = getConfigDefinition(row.key);
      let value: unknown;
      if (!row.isEncrypted) {
        const parsed = def.schema.safeParse(row.value);
        if (!parsed.success) {
          // A stored value the current schema refuses (registry tightened): fall back to the
          // next scope rather than serving an invalid value.
          this.logger.warn(`Ignoring invalid stored value of ${row.key} (${row.scopeType})`);
          continue;
        }
        value = parsed.data;
      }
      add({
        id: row.id,
        key: row.key,
        scopeType: row.scopeType as ConfigScopeType,
        scopeId: row.scopeId,
        value,
        enc: row.isEncrypted ? row.valueEnc : null,
        version: row.version,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
        legacy: false,
      });
    }
    // Legacy tenants.settings values count only when no real TENANT override exists.
    const settings = (tenant.settings ?? {}) as Record<string, unknown>;
    for (const [key, field] of Object.entries(LEGACY_SETTINGS_FIELDS)) {
      if (!isConfigKey(key) || settings[field] === undefined) continue;
      if ((byKey.get(key) ?? []).some((o) => o.scopeType === 'TENANT')) continue;
      const parsed = getConfigDefinition(key).schema.safeParse(settings[field]);
      if (!parsed.success) continue;
      add({
        id: null,
        key,
        scopeType: 'TENANT',
        scopeId: tenantId,
        value: parsed.data,
        enc: null,
        version: 1,
        updatedAt: new Date(0),
        updatedBy: null,
        legacy: true,
      });
    }
    const state: TenantConfigState = {
      tenantId,
      tenantName: tenant.name,
      version: tenant.configVersion,
      checkedAt: Date.now(),
      byKey,
      roleIdByCode: new Map(roles.map((r) => [r.code, r.id])),
    };
    if ((this.generation.get(tenantId) ?? 0) === generation) this.tenants.set(tenantId, state);
    return state;
  }
}
