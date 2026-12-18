/**
 * @file config.service.ts
 * @module config
 *
 * Config Core (SYSTEM_DESIGN §5, ADR-032): resolves registry keys for a scope and administers
 * overrides.
 *
 *   resolve(key, scope?)     the effective value: GATE → SITE → VISITOR_TYPE → ROLE → TENANT →
 *                            registry default (shared `resolveOverride`), from the in-process,
 *                            version-checked ConfigCache. Without a scope: the request's gate/site/
 *                            role. Sensitive keys are decrypted here and only here.
 *   snapshotEtag()/snapshot() `GET /config/snapshot`: non-sensitive effective values for the
 *                            caller, per-type values, label overrides and active lookups.
 *   adminList(scope)         `GET /admin/config`: every key with effective value + overrides.
 *   set / reset              `PUT /admin/config/:key`, `POST …/reset`: one override, validated
 *                            with the key's Zod schema, scope checked against the tenant,
 *                            encrypted when sensitive; history + `CONFIG.SETTING_*` audit in the
 *                            same transaction (ConfigChangeService), version bump, SSE.
 *   history(query)           `GET /admin/config/history`.
 *
 * Secrets never leave the server: admin reads show `{ isSet }`, history stores
 * `{"encrypted":true}`, audit `changes` say "[redacted]", the snapshot omits the key.
 */
import { createHash } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type AuditAction,
  CONFIG_REGISTRY,
  type ConfigAdminItem,
  type ConfigAdminList,
  type ConfigAdminQuery,
  ConfigErrorCode,
  type ConfigDefinition,
  type ConfigHistoryAction,
  type ConfigHistoryItem,
  type ConfigHistoryPage,
  type ConfigHistoryQuery,
  type ConfigKey,
  type ConfigOverride,
  type ConfigScope,
  type ConfigScopeType,
  type ConfigSnapshot,
  type ConfigValue,
  type ResolvedConfig,
  canonicalJson,
  getConfigDefinition,
  isConfigKey,
  resolveOverride,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { type AuditChange, diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import {
  ConfigCache,
  LEGACY_SETTINGS_FIELDS,
  type StoredOverride,
  type TenantConfigState,
} from './config-cache.js';
import { ConfigChangeService, ENCRYPTED_MARKER, jsonColumn } from './config-change.service.js';
import { ConfigCrypto, ConfigDecryptError, configAad } from './config-crypto.js';

/** Scope ids a caller may pass; anything omitted is taken from nowhere (not the request). */
export interface ScopeInput {
  tenantId?: string;
  siteId?: string | null;
  gateId?: string | null;
  visitorTypeId?: string | null;
  roleId?: string | null;
  /** Alternative to roleId (the principal carries the code). */
  roleCode?: string | null;
}

/** Options of {@link ConfigService.set} / {@link ConfigService.reset} for callers that wrap them. */
export interface OverrideWriteOptions {
  /** Audit action instead of CONFIG.SETTING_CHANGED / SETTING_RESET. */
  auditAction?: AuditAction;
  /** Audit `changes` instead of the generated key diff. */
  auditChanges?: AuditChange[];
  /** History action instead of CREATED/UPDATED/DELETED (rollback). */
  historyAction?: ConfigHistoryAction;
  rollbackOfId?: string;
  reason?: string | null;
}

/**
 * Entities whose history rows `POST /admin/config/rollback` can restore. Forms are not here:
 * their published versions are immutable rows, so "going back" is loading an old version into
 * the draft and publishing it (Config Studio form builder), which keeps one publish path.
 */
export const ROLLBACK_ENTITIES = new Set(['ConfigEntry', 'CheckinFlow', 'BadgeTemplate', 'LabelOverride']);

/**
 * Changes whenever the registry (keys, defaults, scopes) changes with a deploy, so cached
 * snapshots of the old code are not reused (part of the ETag).
 */
const REGISTRY_FINGERPRINT = createHash('sha256')
  .update(
    canonicalJson(
      CONFIG_REGISTRY.map((d) => ({ k: d.key, d: d.default, s: d.scopes, x: d.sensitive })),
    ),
  )
  .digest('hex')
  .slice(0, 16);

function unknownKey(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    ConfigErrorCode.CONFIG_KEY_UNKNOWN,
    'This setting does not exist.',
  );
}

function scopeNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    ConfigErrorCode.CONFIG_SCOPE_NOT_FOUND,
    'The site, gate, visitor type or role of this setting was not found.',
  );
}

/** A checked write scope. */
interface WriteScope {
  scopeType: ConfigScopeType;
  scopeId: string;
  /** Site to name in `config.changed` (SITE/GATE scopes), else null. */
  siteId: string | null;
}

/** Resolver + override administration. */
@Injectable()
export class ConfigService {
  private readonly logger = new Logger(ConfigService.name);

  /**
   * @param cache   - Per-tenant overrides.
   * @param crypto  - Secret encryption.
   * @param db      - Tenant-scoped client.
   * @param changes - Transaction + history + version bump + SSE.
   * @param audit   - Audit writer.
   */
  constructor(
    private readonly cache: ConfigCache,
    private readonly crypto: ConfigCrypto,
    private readonly db: TenantPrismaService,
    private readonly changes: ConfigChangeService,
    private readonly audit: AuditService,
  ) {}

  /* ------------------------------------------------------------------------------ resolve -- */

  /**
   * The effective value of a key.
   *
   * @param key   - Registry key.
   * @param scope - Scope ids; omitted = the request's gate, site and role.
   * @returns The value (typed by the registry).
   */
  async resolve<K extends ConfigKey>(key: K, scope?: ScopeInput): Promise<ConfigValue<K>> {
    return (await this.resolveWithSource(key, scope)).value;
  }

  /**
   * The effective value of a key and where it comes from.
   *
   * @param key   - Registry key.
   * @param scope - Scope ids; omitted = the request's gate, site and role.
   * @returns Value + source (`DEFAULT` or the overriding scope).
   */
  async resolveWithSource<K extends ConfigKey>(
    key: K,
    scope?: ScopeInput,
  ): Promise<ResolvedConfig<ConfigValue<K>>> {
    const tenantId = scope?.tenantId ?? RequestContext.requireTenantId();
    const state = await this.cache.get(tenantId);
    const full = this.fullScope(state, scope ?? this.requestScopeInput());
    return this.resolveIn(state, getConfigDefinition(key), full) as ResolvedConfig<ConfigValue<K>>;
  }

  /** The scope of the current request: device gate/site, the user's role. */
  private requestScopeInput(): ScopeInput {
    const ctx = RequestContext.current();
    return {
      siteId: ctx?.siteId ?? null,
      gateId: ctx?.gateId ?? null,
      roleCode: ctx?.principal?.roleCode ?? null,
    };
  }

  private fullScope(state: TenantConfigState, input: ScopeInput): ConfigScope {
    return {
      tenantId: state.tenantId,
      siteId: input.siteId ?? null,
      gateId: input.gateId ?? null,
      visitorTypeId: input.visitorTypeId ?? null,
      roleId: input.roleId ?? (input.roleCode ? (state.roleIdByCode.get(input.roleCode) ?? null) : null),
    };
  }

  private resolveIn(
    state: TenantConfigState,
    def: ConfigDefinition,
    scope: ConfigScope,
  ): ResolvedConfig<unknown> {
    const stored = state.byKey.get(def.key) ?? [];
    // Prefer real rows over the legacy synthetic one (both can only be TENANT).
    const ordered = [...stored].sort((a, b) => Number(a.legacy) - Number(b.legacy));
    const overrides: ConfigOverride[] = ordered.map((o) => ({
      scopeType: o.scopeType,
      scopeId: o.scopeId,
      value: o,
    }));
    const hit = resolveOverride<unknown>(overrides, scope, def.scopes, undefined);
    if (hit.source === 'DEFAULT') return { value: def.default, source: 'DEFAULT' };
    return { value: this.decode(state, def, hit.value as StoredOverride), source: hit.source };
  }

  /** The plain value of an override (decrypting secrets). */
  private decode(state: TenantConfigState, def: ConfigDefinition, o: StoredOverride): unknown {
    if (!o.enc) return o.value;
    let raw: unknown;
    try {
      raw = this.crypto.decrypt(o.enc, configAad(state.tenantId, def.key, o.scopeType, o.scopeId));
    } catch (err) {
      if (!(err instanceof ConfigDecryptError)) throw err;
      // Key rotated or row tampered with: behave as "not set" rather than failing every request
      // that resolves the key; the admin re-enters the secret. Never log the value.
      this.logger.warn(`Cannot decrypt ${def.key} (${o.scopeType}); using the default`);
      return def.default;
    }
    const parsed = def.schema.safeParse(raw);
    return parsed.success ? parsed.data : def.default;
  }

  /* ----------------------------------------------------------------------------- snapshot -- */

  /**
   * The ETag of the caller's snapshot, computed without building it (cheap 304s).
   *
   * @returns The ETag (strong, quoted) and the scope to build with.
   */
  async snapshotEtag(): Promise<{ etag: string; scope: ScopeInput & { siteId: string | null } }> {
    const tenantId = RequestContext.requireTenantId();
    const ctx = RequestContext.get();
    const principal = ctx.principal;
    const state = await this.cache.get(tenantId);
    const scope = {
      siteId: ctx.siteId ?? principal?.siteIds[0] ?? null,
      gateId: ctx.gateId ?? null,
      roleCode: principal?.roleCode ?? null,
    };
    const tag = createHash('sha256')
      .update(
        [tenantId, state.version, scope.siteId, scope.gateId, scope.roleCode, REGISTRY_FINGERPRINT].join('|'),
      )
      .digest('hex')
      .slice(0, 32);
    return { etag: `"cfg-${tag}"`, scope };
  }

  /**
   * Builds `GET /config/snapshot` for the caller.
   *
   * @param scope - From {@link snapshotEtag}.
   * @returns The snapshot (no sensitive key).
   */
  async snapshot(scope: ScopeInput & { siteId: string | null }): Promise<ConfigSnapshot> {
    const tenantId = RequestContext.requireTenantId();
    const state = await this.cache.get(tenantId);
    const full = this.fullScope(state, scope);
    const values: Record<string, unknown> = {};
    const visitorTypeValues: Record<string, Record<string, unknown>> = {};
    for (const def of CONFIG_REGISTRY as readonly ConfigDefinition[]) {
      if (def.sensitive) continue;
      const base = this.resolveIn(state, def, full).value;
      values[def.key] = base;
      if (!def.scopes.includes('VISITOR_TYPE')) continue;
      const typeIds = new Set(
        (state.byKey.get(def.key) ?? [])
          .filter((o) => o.scopeType === 'VISITOR_TYPE')
          .map((o) => o.scopeId),
      );
      for (const typeId of typeIds) {
        const v = this.resolveIn(state, def, { ...full, visitorTypeId: typeId }).value;
        if (canonicalJson(v) === canonicalJson(base)) continue;
        (visitorTypeValues[typeId] ??= {})[def.key] = v;
      }
    }
    const [labels, lists] = await Promise.all([
      this.db.client.labelOverride.findMany({ select: { locale: true, key: true, text: true } }),
      this.db.client.lookupList.findMany({
        where: { isActive: true },
        orderBy: { code: 'asc' },
        include: {
          items: {
            where: { isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
            select: { id: true, code: true, label: true, meta: true },
          },
        },
      }),
    ]);
    const labelMap: Record<string, Record<string, string>> = {};
    for (const l of labels) (labelMap[l.locale] ??= {})[l.key] = l.text;
    return {
      version: state.version,
      scope: {
        siteId: full.siteId ?? null,
        gateId: full.gateId ?? null,
        roleCode: scope.roleCode ?? '',
      },
      values,
      visitorTypeValues,
      labels: labelMap,
      lookups: lists.map((l) => ({
        id: l.id,
        code: l.code,
        name: l.name,
        items: l.items.map((i) => ({
          id: i.id,
          code: i.code,
          label: i.label,
          meta: (i.meta ?? {}) as Record<string, unknown>,
        })),
      })),
    };
  }

  /* ---------------------------------------------------------------------------- admin read -- */

  /**
   * `GET /admin/config`: every key with its effective value for a scope and all its overrides.
   *
   * @param query - Optional site / gate / visitor type / role (a gate implies its site).
   * @returns Version + items in registry order.
   * @throws AppException 404 CONFIG_SCOPE_NOT_FOUND for an unknown gate.
   */
  async adminList(query: ConfigAdminQuery): Promise<ConfigAdminList> {
    const tenantId = RequestContext.requireTenantId();
    let siteId = query.siteId ?? null;
    if (query.gateId) {
      const gate = await this.db.client.gate.findFirst({
        where: { id: query.gateId },
        select: { siteId: true },
      });
      if (!gate) throw scopeNotFound();
      siteId = gate.siteId;
    }
    const state = await this.cache.get(tenantId);
    const full = this.fullScope(state, {
      siteId,
      gateId: query.gateId ?? null,
      visitorTypeId: query.visitorTypeId ?? null,
      roleId: query.roleId ?? null,
    });
    const labels = await this.scopeLabels(state);
    const userIds = [
      ...new Set(
        [...state.byKey.values()].flat().flatMap((o) => (o.updatedBy ? [o.updatedBy] : [])),
      ),
    ];
    const users = userIds.length
      ? await this.db.client.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true },
        })
      : [];
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const items: ConfigAdminItem[] = (CONFIG_REGISTRY as readonly ConfigDefinition[]).map((def) => {
      const resolved = this.resolveIn(state, def, full);
      return {
        key: def.key,
        sensitive: def.sensitive,
        effective: def.sensitive
          ? { isSet: resolved.source !== 'DEFAULT' || resolved.value !== null }
          : { value: resolved.value },
        source: resolved.source,
        overrides: (state.byKey.get(def.key) ?? []).map((o) => ({
          scopeType: o.scopeType,
          scopeId: o.scopeId,
          scopeLabel: labels.get(`${o.scopeType}:${o.scopeId.toLowerCase()}`) ?? o.scopeType,
          shown: def.sensitive ? { isSet: true } : { value: o.value },
          version: o.version,
          updatedAt: o.updatedAt.toISOString(),
          updatedByName: o.updatedBy ? (userName.get(o.updatedBy) ?? null) : null,
        })),
      };
    });
    return { version: state.version, items };
  }

  /** Display names of every scope object of the tenant, keyed `TYPE:id`. */
  private async scopeLabels(state: TenantConfigState): Promise<Map<string, string>> {
    const [sites, gates, types, roles] = await Promise.all([
      this.db.client.site.findMany({ select: { id: true, name: true } }),
      this.db.client.gate.findMany({
        select: { id: true, name: true, site: { select: { name: true } } },
      }),
      this.db.client.visitorType.findMany({ select: { id: true, name: true } }),
      this.db.client.role.findMany({ select: { id: true, name: true } }),
    ]);
    const map = new Map<string, string>([[`TENANT:${state.tenantId}`, state.tenantName]]);
    for (const s of sites) map.set(`SITE:${s.id}`, s.name);
    for (const g of gates) map.set(`GATE:${g.id}`, `${g.site.name} / ${g.name}`);
    for (const t of types) map.set(`VISITOR_TYPE:${t.id}`, t.name);
    for (const r of roles) map.set(`ROLE:${r.id}`, r.name);
    return map;
  }

  /**
   * The admin view of one key (tenant scope), after a write.
   *
   * @param key - Registry key.
   * @returns The item.
   */
  async adminItem(key: ConfigKey): Promise<ConfigAdminItem> {
    const list = await this.adminList({});
    const item = list.items.find((i) => i.key === key);
    // The list is built from the registry, which contains every ConfigKey.
    if (!item) throw unknownKey();
    return item;
  }

  /* --------------------------------------------------------------------------- admin write -- */

  /**
   * Looks up a key for a write.
   *
   * @throws AppException 404 CONFIG_KEY_UNKNOWN.
   */
  definition(key: string): ConfigDefinition & { key: ConfigKey } {
    if (!isConfigKey(key)) throw unknownKey();
    return getConfigDefinition(key) as ConfigDefinition & { key: ConfigKey };
  }

  /** Checks the scope is allowed for the key and exists in the tenant. */
  private async writeScope(
    def: ConfigDefinition,
    scopeType: ConfigScopeType,
    scopeId: string | undefined,
  ): Promise<WriteScope> {
    if (!def.scopes.includes(scopeType)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ConfigErrorCode.CONFIG_SCOPE_NOT_ALLOWED,
        'This setting cannot be set at that level.',
        { allowedScopes: def.scopes },
      );
    }
    const tenantId = RequestContext.requireTenantId();
    const id = scopeId?.toLowerCase();
    switch (scopeType) {
      case 'TENANT':
        if (id && id !== tenantId.toLowerCase()) throw scopeNotFound();
        return { scopeType, scopeId: tenantId, siteId: null };
      case 'SITE': {
        const site = await this.db.client.site.findFirst({ where: { id }, select: { id: true } });
        if (!site) throw scopeNotFound();
        return { scopeType, scopeId: site.id, siteId: site.id };
      }
      case 'GATE': {
        const gate = await this.db.client.gate.findFirst({
          where: { id },
          select: { id: true, siteId: true },
        });
        if (!gate) throw scopeNotFound();
        return { scopeType, scopeId: gate.id, siteId: gate.siteId };
      }
      case 'VISITOR_TYPE': {
        const t = await this.db.client.visitorType.findFirst({ where: { id }, select: { id: true } });
        if (!t) throw scopeNotFound();
        return { scopeType, scopeId: t.id, siteId: null };
      }
      case 'ROLE': {
        const r = await this.db.client.role.findFirst({ where: { id }, select: { id: true } });
        if (!r) throw scopeNotFound();
        return { scopeType, scopeId: r.id, siteId: null };
      }
    }
  }

  /** The legacy tenants.settings value of a key, if any (TENANT scope only). */
  private async legacyValue(
    tx: TenantTx,
    key: string,
    scope: WriteScope,
  ): Promise<{ settings: Record<string, unknown>; field: string; value: unknown } | null> {
    const field = LEGACY_SETTINGS_FIELDS[key];
    if (!field || scope.scopeType !== 'TENANT') return null;
    const tenant = await tx.tenant.findFirst({ where: { id: scope.scopeId }, select: { settings: true } });
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    return { settings, field, value: settings[field] };
  }

  /** Removes the legacy copy so it can never come back after a reset. */
  private async dropLegacy(
    tx: TenantTx,
    legacy: { settings: Record<string, unknown>; field: string; value: unknown } | null,
    tenantId: string,
  ): Promise<void> {
    if (!legacy || legacy.value === undefined) return;
    const rest = { ...legacy.settings };
    delete rest[legacy.field];
    await tx.tenant.update({ where: { id: tenantId }, data: { settings: rest as Prisma.InputJsonValue } });
  }

  /** Decodes a stored entry's value inside a write (secrets → marker, never decrypted). */
  private storedValue(
    def: ConfigDefinition,
    row: { isEncrypted: boolean; value: unknown },
  ): unknown {
    return def.sensitive || row.isEncrypted ? ENCRYPTED_MARKER : row.value;
  }

  /**
   * Sets an override (`PUT /admin/config/:key`).
   *
   * @param key     - Registry key.
   * @param body    - Scope, value, optional reason.
   * @param options - Wrapping callers (settings, rollback) adjust audit/history.
   * @returns The key's admin item (tenant scope).
   * @throws 404 CONFIG_KEY_UNKNOWN / CONFIG_SCOPE_NOT_FOUND, 400 CONFIG_SCOPE_NOT_ALLOWED /
   *         VALIDATION_FAILED (path `value…`), 409 CONFIG_UNCHANGED.
   * @sideeffect Upserts config_entries; history CREATED/UPDATED; audit CONFIG.SETTING_CHANGED;
   *             version bump; SSE config.changed.
   */
  async set(
    key: string,
    body: { scopeType: ConfigScopeType; scopeId?: string; value: unknown; reason?: string },
    options: OverrideWriteOptions = {},
  ): Promise<ConfigAdminItem> {
    const def = this.definition(key);
    const parsed = def.schema.safeParse(body.value);
    if (!parsed.success) {
      throw new ValidationFailedException(
        toValidationIssues(parsed.error.issues).map((i) => ({
          ...i,
          path: i.path ? `value.${i.path}` : 'value',
        })),
      );
    }
    const value = parsed.data;
    const scope = await this.writeScope(def, body.scopeType, body.scopeId);
    const reason = options.reason ?? body.reason ?? null;
    await this.changes.apply(async (tx, change) => {
      const existing = await tx.configEntry.findFirst({
        where: { key: def.key, scopeType: scope.scopeType, scopeId: scope.scopeId },
      });
      const legacy = await this.legacyValue(tx, def.key, scope);
      const hadBefore = existing !== null || (legacy !== null && legacy.value !== undefined);
      const before = existing ? this.storedValue(def, existing) : legacy?.value;
      if (
        hadBefore &&
        !def.sensitive &&
        canonicalJson(before ?? null) === canonicalJson(value ?? null)
      ) {
        throw new AppException(
          HttpStatus.CONFLICT,
          ConfigErrorCode.CONFIG_UNCHANGED,
          'This setting already has that value here.',
        );
      }
      const userId = RequestContext.get().principal?.userId ?? null;
      const stored = def.sensitive
        ? {
            isEncrypted: true,
            value: Prisma.DbNull,
            valueEnc: this.crypto.encrypt(
              value,
              configAad(change.tenantId, def.key, scope.scopeType, scope.scopeId),
            ),
          }
        : {
            isEncrypted: false,
            // A JSON null (nullable keys) is a value, not "no value": store jsonb 'null'.
            value: value === null ? Prisma.JsonNull : (jsonColumn(value) as Prisma.InputJsonValue),
            valueEnc: null,
          };
      const row = existing
        ? await tx.configEntry.update({
            where: { id: existing.id },
            data: { ...stored, version: existing.version + 1, updatedBy: userId },
          })
        : await tx.configEntry.create({
            data: {
              id: uuidv7(),
              tenantId: change.tenantId,
              key: def.key,
              scopeType: scope.scopeType,
              scopeId: scope.scopeId,
              ...stored,
              version: 1,
              updatedBy: userId,
            },
          });
      await this.dropLegacy(tx, legacy, change.tenantId);
      await change.history({
        entity: 'ConfigEntry',
        entityId: row.id,
        configKey: def.key,
        scopeType: scope.scopeType,
        scopeId: scope.scopeId,
        version: row.version,
        action: options.historyAction ?? (hadBefore ? 'UPDATED' : 'CREATED'),
        before: hadBefore ? { value: before ?? null } : null,
        after: { value: def.sensitive ? ENCRYPTED_MARKER : value },
        reason,
        rollbackOfId: options.rollbackOfId ?? null,
      });
      await this.audit.record(tx, {
        action: options.auditAction ?? 'CONFIG.SETTING_CHANGED',
        entity: 'ConfigEntry',
        entityId: row.id,
        entityLabel: `Setting ${def.key} @ ${scope.scopeType}`,
        changes:
          options.auditChanges ??
          diff(
            { [def.key]: hadBefore ? (before ?? null) : null },
            { [def.key]: value },
            def.sensitive ? { secret: [def.key] } : {},
          ),
        reason,
        meta: { key: def.key, scopeType: scope.scopeType, scopeId: scope.scopeId, version: row.version },
      });
      change.bump(scope.siteId);
    });
    return this.adminItem(def.key);
  }

  /**
   * Removes an override (`POST /admin/config/:key/reset`): the scope inherits again.
   *
   * @param key     - Registry key.
   * @param body    - Scope and optional reason.
   * @param options - Wrapping callers (rollback) adjust audit/history.
   * @returns The key's admin item (tenant scope).
   * @throws 404 CONFIG_KEY_UNKNOWN / CONFIG_SCOPE_NOT_FOUND / CONFIG_OVERRIDE_NOT_FOUND,
   *         400 CONFIG_SCOPE_NOT_ALLOWED.
   * @sideeffect Deletes the entry; history DELETED; audit CONFIG.SETTING_RESET; bump; SSE.
   */
  async reset(
    key: string,
    body: { scopeType: ConfigScopeType; scopeId?: string; reason?: string },
    options: OverrideWriteOptions = {},
  ): Promise<ConfigAdminItem> {
    const def = this.definition(key);
    const scope = await this.writeScope(def, body.scopeType, body.scopeId);
    const reason = options.reason ?? body.reason ?? null;
    await this.changes.apply(async (tx, change) => {
      const existing = await tx.configEntry.findFirst({
        where: { key: def.key, scopeType: scope.scopeType, scopeId: scope.scopeId },
      });
      const legacy = await this.legacyValue(tx, def.key, scope);
      if (!existing && (legacy === null || legacy.value === undefined)) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          ConfigErrorCode.CONFIG_OVERRIDE_NOT_FOUND,
          'There is no value set here to reset.',
        );
      }
      const before = existing ? this.storedValue(def, existing) : legacy?.value;
      if (existing) await tx.configEntry.delete({ where: { id: existing.id } });
      await this.dropLegacy(tx, legacy, change.tenantId);
      const entityId = existing?.id ?? `legacy:${def.key}`;
      await change.history({
        entity: 'ConfigEntry',
        entityId,
        configKey: def.key,
        scopeType: scope.scopeType,
        scopeId: scope.scopeId,
        version: existing?.version ?? 1,
        action: options.historyAction ?? 'DELETED',
        before: { value: before ?? null },
        after: null,
        reason,
        rollbackOfId: options.rollbackOfId ?? null,
      });
      await this.audit.record(tx, {
        action: options.auditAction ?? 'CONFIG.SETTING_RESET',
        entity: 'ConfigEntry',
        entityId,
        entityLabel: `Setting ${def.key} @ ${scope.scopeType}`,
        changes:
          options.auditChanges ??
          diff({ [def.key]: before ?? null }, { [def.key]: null }, def.sensitive ? { secret: [def.key] } : {}),
        reason,
        meta: { key: def.key, scopeType: scope.scopeType, scopeId: scope.scopeId },
      });
      change.bump(scope.siteId);
    });
    return this.adminItem(def.key);
  }

  /* ------------------------------------------------------------------------------ history -- */

  /**
   * `GET /admin/config/history`, newest first.
   *
   * @param query - Filters + cursor.
   * @returns One page.
   */
  async history(query: ConfigHistoryQuery): Promise<ConfigHistoryPage> {
    const rows = await this.db.client.configHistory.findMany({
      where: {
        ...(query.entity ? { entity: query.entity } : {}),
        ...(query.entityId ? { entityId: query.entityId } : {}),
        ...(query.key ? { configKey: query.key } : {}),
        // UUID v7 ids are time-ordered, so "older than the cursor" is `id < cursor`.
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(toHistoryItem),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

/** Is this JSON the encrypted marker? */
export function isEncryptedMarker(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>).encrypted === true
  );
}

/**
 * Can `POST /admin/config/rollback` restore this history row?
 *
 * @param row - History row.
 * @returns true for supported entities whose `after` is restorable (no secret).
 */
export function canRollback(row: {
  entity: string;
  configKey: string | null;
  before?: unknown;
  after: unknown;
  action?: string;
}): boolean {
  // Draft rows never changed what devices run.
  if (row.action === 'DRAFT_SAVED') return false;
  if (!ROLLBACK_ENTITIES.has(row.entity)) return false;
  const after = row.after as Record<string, unknown> | null;
  switch (row.entity) {
    case 'ConfigEntry':
      if (!row.configKey || !isConfigKey(row.configKey)) return false;
      return after === null || !isEncryptedMarker(after.value);
    case 'LabelOverride':
      // A DRAFT/none row has neither side; anything else names locale + key on one side.
      return after !== null || (row.before ?? null) !== null;
    default:
      return after !== null && typeof after === 'object' && 'definition' in after;
  }
}

/** Maps a history row to the contract. */
export function toHistoryItem(row: {
  id: string;
  entity: string;
  entityId: string;
  configKey: string | null;
  scopeType: string | null;
  scopeId: string | null;
  version: number;
  action: string;
  before: unknown;
  after: unknown;
  changedByName: string | null;
  reason: string | null;
  rollbackOfId: string | null;
  at: Date;
}): ConfigHistoryItem {
  return {
    id: row.id,
    entity: row.entity as ConfigHistoryItem['entity'],
    entityId: row.entityId,
    configKey: row.configKey,
    scopeType: row.scopeType as ConfigHistoryItem['scopeType'],
    scopeId: row.scopeId,
    version: row.version,
    action: row.action as ConfigHistoryItem['action'],
    before: row.before ?? null,
    after: row.after ?? null,
    changedByName: row.changedByName,
    reason: row.reason,
    rollbackOfId: row.rollbackOfId,
    at: row.at.toISOString(),
    canRollback: canRollback(row),
  };
}
