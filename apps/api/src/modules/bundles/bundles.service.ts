/**
 * @file bundles.service.ts
 * @module bundles
 *
 * Config export / import and industry presets (ROADMAP Step 7, SYSTEM_DESIGN §5.10, ADR-034;
 * contract packages/shared/src/contracts/bundles.ts).
 *
 * Export: one JSON bundle of the tenant's portable configuration keyed by natural keys (codes,
 * names), never row ids. Sensitive settings and settings that hold row ids are left out.
 *
 * Import / preset apply: "upsert by natural key, never delete".
 *   1. validate: Zod (ConfigBundleSchema), duplicate keys, setting values against the registry,
 *      and references (USER:<id> must exist here; a type's policy / badge template and a flow's
 *      visitor type must exist here or in the bundle) → 400 BUNDLE_INVALID /
 *      BUNDLE_REFERENCE_MISSING with the issue list;
 *   2. plan: per item CREATE | UPDATE (changed field names) | UNCHANGED;
 *   3. dryRun (the default) returns the plan; otherwise the SAME code path writes it in ONE
 *      ConfigChangeService transaction: per-entity config_history rows (action IMPORTED, the
 *      same snapshot shapes the owning services write, so version lookup and rollback keep
 *      working), one `Bundle` history row, ONE CONFIG.BUNDLE_IMPORTED / CONFIG.PRESET_APPLIED
 *      audit record with counts (no values), and one config version bump. A published form
 *      goes through VisitorTypesService.publishInTx, which adds its own CONFIG.FORM_PUBLISHED.
 *
 * Dry run and apply share one function so the plan shown is exactly what apply does; the dry
 * run uses a transaction too (reads only) for a consistent snapshot.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  BUNDLE_SECTIONS,
  BundleErrorCode,
  type BundleImportResult,
  type BundlePlanItem,
  CONFIG_BUNDLE_FORMAT,
  CONFIG_BUNDLE_VERSION,
  CONFIG_PRESETS,
  CONFIG_REGISTRY,
  type ConfigBundle,
  ConfigBundleSchema,
  type FormDefinition,
  type PresetSummary,
  findPreset,
  getConfigDefinition,
  isConfigKey,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { snapshotOf as policySnapshot } from '../approval-policies/approval-policies.service.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService, jsonColumn } from '../config/config-change.service.js';
import { ConfigService } from '../config/config.service.js';
import { DEFAULT_FORM_DEFINITION, VisitorTypesService } from '../visitor-types/visitor-types.service.js';
import {
  countPlan,
  duplicateKeyIssues,
  isPortableSetting,
  planAction,
  sameValue,
  userReferences,
} from './bundle-plan.js';

/**
 * Transaction limits of an import or its dry run. A bundle may hold thousands of labels, checked
 * and written one by one, which does not fit in Prisma's default 5 seconds.
 */
const IMPORT_TX = { timeout: 120_000, maxWait: 10_000 } as const;

/** How an import is recorded in the audit trail. */
interface ImportSource {
  kind: 'IMPORT' | 'PRESET';
  presetCode?: string;
}

/** Shared state of one plan/apply run. */
interface Run {
  tx: TenantTx;
  /** null = dry run (no writes). */
  change: ConfigChange | null;
  bundle: ConfigBundle;
  items: BundlePlanItem[];
  warnings: string[];
  userId: string | null;
}

function invalid(message: string, issues: unknown): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, BundleErrorCode.BUNDLE_INVALID, message, { issues });
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return jsonColumn(value) as Prisma.InputJsonValue;
}

/** Config export / import and presets. */
@Injectable()
export class BundlesService {
  /**
   * @param db           - Tenant-scoped client.
   * @param audit        - Audit writer.
   * @param changes      - Config change wrapper (history + bump + SSE).
   * @param config       - Effective setting values (export, plan).
   * @param visitorTypes - Form publishing inside the import transaction.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
    private readonly config: ConfigService,
    private readonly visitorTypes: VisitorTypesService,
  ) {}

  /* ------------------------------------------------------------------------- export -- */

  /**
   * Builds the tenant's bundle.
   *
   * @returns The bundle (parses with ConfigBundleSchema).
   * @sideeffect Audit CONFIG.BUNDLE_EXPORTED (counts only).
   */
  async exportBundle(): Promise<ConfigBundle> {
    const db = this.db.client;
    const settings: ConfigBundle['settings'] = [];
    for (const def of CONFIG_REGISTRY) {
      if (def.sensitive || !def.scopes.includes('TENANT')) continue;
      const resolved = await this.config.resolveWithSource(def.key, {});
      if (resolved.source === 'DEFAULT' || resolved.source.scopeType !== 'TENANT') continue;
      if (!isPortableSetting(def.key, resolved.value)) continue;
      settings.push({ key: def.key, value: resolved.value });
    }
    const [types, lists, labels, badges, policies, rules, templates, flows] = await Promise.all([
      db.visitorType.findMany({
        where: { publishedFormVersionId: { not: null } },
        include: {
          publishedFormVersion: { select: { definition: true } },
          approvalPolicy: { select: { name: true } },
          badgeTemplate: { select: { name: true } },
        },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      }),
      db.lookupList.findMany({ include: { items: { orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] } }, orderBy: { code: 'asc' } }),
      db.labelOverride.findMany({ orderBy: [{ locale: 'asc' }, { key: 'asc' }] }),
      db.badgeTemplate.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
      db.approvalPolicy.findMany({ orderBy: { name: 'asc' } }),
      db.notificationRule.findMany({ orderBy: { name: 'asc' } }),
      db.notificationTemplate.findMany({ orderBy: [{ event: 'asc' }, { channel: 'asc' }, { locale: 'asc' }] }),
      db.checkinFlow.findMany({
        where: { siteId: null, gateId: null, isActive: true },
        include: { visitorType: { select: { code: true } } },
        orderBy: { name: 'asc' },
      }),
    ]);
    const raw = {
      format: CONFIG_BUNDLE_FORMAT,
      version: CONFIG_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      settings,
      visitorTypes: types.map((t) => ({
        code: t.code,
        name: t.name,
        color: t.color,
        requiresApproval: t.requiresApproval,
        photoRequired: t.photoRequired,
        maxDurationMinutes: t.maxDurationMinutes,
        maxStayEnabled: t.maxStayEnabled,
        isActive: t.isActive,
        sortOrder: t.sortOrder,
        form: t.publishedFormVersion?.definition ?? null,
        approvalPolicy: t.approvalPolicy?.name ?? null,
        badgeTemplate: t.badgeTemplate?.name ?? null,
      })),
      lookups: lists.map((l) => ({
        code: l.code,
        name: l.name,
        description: l.description,
        isActive: l.isActive,
        items: l.items.map((i) => ({ code: i.code, label: i.label, sortOrder: i.sortOrder, isActive: i.isActive })),
      })),
      labels: labels.map((l) => ({ locale: l.locale, key: l.key, text: l.text })),
      badgeTemplates: badges.map((b) => ({
        name: b.name,
        paper: b.paper,
        copies: b.copies,
        definition: b.definition,
        isDefault: b.isDefault,
      })),
      approvalPolicies: policies.map((p) => ({
        name: p.name,
        priority: p.priority,
        onFinalTimeout: p.onFinalTimeout,
        definition: p.definition,
        isActive: p.isActive,
      })),
      notificationRules: rules.map((r) => ({
        name: r.name,
        event: r.event,
        recipient: r.recipient,
        definition: r.definition,
        isActive: r.isActive,
      })),
      notificationTemplates: templates.map((t) => ({
        event: t.event,
        channel: t.channel,
        locale: t.locale,
        title: t.title,
        body: t.body,
        isActive: t.isActive,
      })),
      checkinFlows: flows.map((f) => ({
        name: f.name,
        visitorType: f.visitorType?.code ?? null,
        definition: f.definition,
        isActive: f.isActive,
      })),
    };
    // Parse what we export: a row that no longer validates (hand-edited DB) fails loudly here
    // instead of producing a bundle that cannot be imported.
    const bundle = ConfigBundleSchema.parse(raw);
    await this.audit.recordOutcome({
      action: 'CONFIG.BUNDLE_EXPORTED',
      entity: 'Bundle',
      entityId: null,
      entityLabel: 'Configuration export',
      meta: Object.fromEntries(BUNDLE_SECTIONS.map((s) => [s, bundle[s].length])),
    });
    return bundle;
  }

  /* ------------------------------------------------------------------ import / presets -- */

  /** @returns The built-in presets. */
  listPresets(): PresetSummary[] {
    return CONFIG_PRESETS.map((p) => ({
      code: p.code,
      name: p.name,
      description: p.description,
      visitorTypes: (p.bundle.visitorTypes ?? []).map((t) => t.code),
    }));
  }

  /**
   * Applies (or plans) a preset.
   *
   * @param code   - Preset code.
   * @param dryRun - Plan only.
   * @returns The plan / result.
   * @throws 404 PRESET_NOT_FOUND; see {@link importBundle}.
   */
  async applyPreset(code: string, dryRun: boolean): Promise<BundleImportResult> {
    const preset = findPreset(code);
    if (!preset) throw new AppException(HttpStatus.NOT_FOUND, BundleErrorCode.PRESET_NOT_FOUND, 'There is no such preset.');
    return this.importBundle(preset.bundle, dryRun, { kind: 'PRESET', presetCode: preset.code });
  }

  /**
   * Plans or applies a bundle.
   *
   * @param raw    - The bundle JSON (validated here).
   * @param dryRun - Plan only (default of the route).
   * @param source - Import or preset (audit action).
   * @returns Plan items, counts and warnings.
   * @throws 400 BUNDLE_INVALID / BUNDLE_REFERENCE_MISSING with `details.issues`.
   * @sideeffect When applied: see file header.
   */
  async importBundle(raw: unknown, dryRun: boolean, source: ImportSource = { kind: 'IMPORT' }): Promise<BundleImportResult> {
    const parsed = ConfigBundleSchema.safeParse(raw);
    if (!parsed.success) throw invalid('The bundle is not valid.', toValidationIssues(parsed.error.issues));
    const bundle = parsed.data;
    const dupes = duplicateKeyIssues(bundle);
    if (dupes.length > 0) throw invalid('The bundle repeats some entries.', dupes);
    const settingIssues = this.settingIssues(bundle);
    if (settingIssues.length > 0) throw invalid('Some settings have invalid values.', settingIssues);
    await this.checkReferences(bundle);

    const userId = RequestContext.get().principal?.userId ?? null;
    const work = async (tx: TenantTx, change: ConfigChange | null): Promise<BundleImportResult> => {
      const run: Run = { tx, change, bundle, items: [], warnings: [], userId };
      await this.settings(run);
      await this.lookups(run);
      await this.labels(run);
      await this.badgeTemplates(run);
      await this.approvalPolicies(run);
      await this.types(run);
      await this.flows(run);
      await this.notificationRules(run);
      await this.notificationTemplates(run);
      const counts = countPlan(run.items);
      if (change && counts.create + counts.update > 0) {
        const historyId = source.presetCode ? `preset:${source.presetCode}` : `import:${uuidv7()}`;
        await change.history({
          entity: 'Bundle',
          entityId: historyId,
          version: 1,
          action: 'IMPORTED',
          after: {
            description: bundle.description ?? null,
            counts,
            items: run.items.filter((i) => i.action !== 'UNCHANGED').map((i) => ({ section: i.section, key: i.key, action: i.action })),
          },
        });
        await this.audit.record(tx, {
          action: source.kind === 'PRESET' ? 'CONFIG.PRESET_APPLIED' : 'CONFIG.BUNDLE_IMPORTED',
          entity: 'Bundle',
          entityId: historyId,
          entityLabel: source.presetCode ? `Preset ${source.presetCode}` : 'Configuration import',
          meta: {
            ...counts,
            sections: Object.fromEntries(
              BUNDLE_SECTIONS.map((s) => [s, run.items.filter((i) => i.section === s && i.action !== 'UNCHANGED').length]),
            ),
          },
        });
        change.bump();
      }
      return { dryRun: change === null, items: run.items, counts, warnings: run.warnings };
    };
    if (dryRun) return this.db.client.$transaction((tx) => work(tx, null), IMPORT_TX);
    return this.changes.apply((tx, change) => work(tx, change), IMPORT_TX);
  }

  /** Registry checks of the settings section (unknown / non-TENANT keys are warnings later). */
  private settingIssues(bundle: ConfigBundle): string[] {
    const issues: string[] = [];
    for (const s of bundle.settings) {
      if (!isConfigKey(s.key)) continue;
      const def = getConfigDefinition(s.key);
      if (def.sensitive || !def.scopes.includes('TENANT')) continue;
      const parsed = def.schema.safeParse(s.value);
      if (!parsed.success) issues.push(`settings.${s.key}: ${parsed.error.issues[0]?.message ?? 'invalid value'}`);
    }
    return issues;
  }

  /** Every cross-reference must resolve here or inside the bundle. */
  private async checkReferences(bundle: ConfigBundle): Promise<void> {
    const db = this.db.client;
    const missing: string[] = [];
    const userIds = userReferences(bundle);
    if (userIds.length > 0) {
      const found = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true } });
      const have = new Set(found.map((u) => u.id.toLowerCase()));
      for (const id of userIds) if (!have.has(id)) missing.push(`USER:${id}`);
    }
    const [policies, badges, types] = await Promise.all([
      db.approvalPolicy.findMany({ select: { name: true } }),
      db.badgeTemplate.findMany({ select: { name: true } }),
      db.visitorType.findMany({ select: { code: true } }),
    ]);
    const policyNames = new Set([...policies.map((p) => p.name), ...bundle.approvalPolicies.map((p) => p.name)]);
    const badgeNames = new Set([...badges.map((b) => b.name), ...bundle.badgeTemplates.map((b) => b.name)]);
    const typeCodes = new Set([...types.map((t) => t.code), ...bundle.visitorTypes.map((t) => t.code)]);
    for (const t of bundle.visitorTypes) {
      if (t.approvalPolicy && !policyNames.has(t.approvalPolicy)) missing.push(`approval policy "${t.approvalPolicy}" (type ${t.code})`);
      if (t.badgeTemplate && !badgeNames.has(t.badgeTemplate)) missing.push(`badge template "${t.badgeTemplate}" (type ${t.code})`);
    }
    for (const f of bundle.checkinFlows) {
      if (f.visitorType && !typeCodes.has(f.visitorType)) missing.push(`visitor type ${f.visitorType} (flow "${f.name}")`);
    }
    if (missing.length > 0) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        BundleErrorCode.BUNDLE_REFERENCE_MISSING,
        'The bundle refers to things that do not exist here.',
        { issues: missing },
      );
    }
  }

  /* ---------------------------------------------------------------------- sections -- */

  private async settings(run: Run): Promise<void> {
    const tenantId = RequestContext.requireTenantId();
    for (const s of run.bundle.settings) {
      if (!isConfigKey(s.key)) {
        run.warnings.push(`Setting ${s.key} is not known to this version; skipped.`);
        continue;
      }
      const def = getConfigDefinition(s.key);
      if (def.sensitive || !def.scopes.includes('TENANT') || !isPortableSetting(s.key, s.value)) {
        run.warnings.push(`Setting ${s.key} cannot be imported (secret, not tenant-wide or tied to this tenant's rows); skipped.`);
        continue;
      }
      const value = def.schema.parse(s.value) as unknown;
      const current = await this.config.resolve(s.key, {});
      const existing = await run.tx.configEntry.findFirst({ where: { key: s.key, scopeType: 'TENANT', scopeId: tenantId } });
      const action = sameValue(current, value) ? 'UNCHANGED' : existing ? 'UPDATE' : 'CREATE';
      run.items.push({ section: 'settings', key: s.key, action, fields: action === 'UPDATE' ? ['value'] : [] });
      if (!run.change || action === 'UNCHANGED') continue;
      const stored = { isEncrypted: false, value: value === null ? Prisma.JsonNull : asJson(value), valueEnc: null };
      const row = existing
        ? await run.tx.configEntry.update({
            where: { id: existing.id },
            data: { ...stored, version: existing.version + 1, updatedBy: run.userId },
          })
        : await run.tx.configEntry.create({
            data: { id: uuidv7(), tenantId, key: s.key, scopeType: 'TENANT', scopeId: tenantId, ...stored, version: 1, updatedBy: run.userId },
          });
      await run.change.history({
        entity: 'ConfigEntry',
        entityId: row.id,
        configKey: s.key,
        scopeType: 'TENANT',
        scopeId: tenantId,
        version: row.version,
        action: 'IMPORTED',
        before: existing ? { value: existing.value } : null,
        after: { value },
      });
    }
  }

  private async lookups(run: Run): Promise<void> {
    for (const l of run.bundle.lookups) {
      const existing = await run.tx.lookupList.findFirst({ where: { code: l.code }, include: { items: true } });
      const next = { name: l.name, description: l.description, isActive: l.isActive };
      const plan = planAction(existing ? { name: existing.name, description: existing.description, isActive: existing.isActive } : null, next);
      const itemChanges = l.items.filter((i) => {
        const cur = existing?.items.find((x) => x.code === i.code);
        return !cur || planAction({ label: cur.label, sortOrder: cur.sortOrder, isActive: cur.isActive }, { label: i.label, sortOrder: i.sortOrder, isActive: i.isActive }).action !== 'UNCHANGED';
      });
      const fields = [...plan.fields, ...(existing && itemChanges.length > 0 ? ['items'] : [])];
      const action = plan.action === 'CREATE' ? 'CREATE' : fields.length > 0 ? 'UPDATE' : 'UNCHANGED';
      run.items.push({ section: 'lookups', key: l.code, action, fields: action === 'UPDATE' ? fields : [] });
      if (!run.change || action === 'UNCHANGED') continue;
      const listId = existing?.id ?? uuidv7();
      if (existing) {
        if (plan.action === 'UPDATE') await run.tx.lookupList.update({ where: { id: listId }, data: next });
      } else {
        await run.tx.lookupList.create({ data: { id: listId, tenantId: run.change.tenantId, code: l.code, ...next } });
      }
      for (const i of itemChanges) {
        const cur = existing?.items.find((x) => x.code === i.code);
        const data = { label: i.label, sortOrder: i.sortOrder, isActive: i.isActive };
        if (cur) await run.tx.lookupItem.update({ where: { id: cur.id }, data });
        else await run.tx.lookupItem.create({ data: { id: uuidv7(), tenantId: run.change.tenantId, listId, code: i.code, ...data } });
      }
      await run.change.history({
        entity: 'LookupList',
        entityId: listId,
        version: 0,
        action: 'IMPORTED',
        before: existing
          ? { code: existing.code, name: existing.name, description: existing.description, isActive: existing.isActive, items: existing.items.map((i) => i.code) }
          : null,
        after: { code: l.code, ...next, items: l.items },
      });
    }
  }

  private async labels(run: Run): Promise<void> {
    for (const l of run.bundle.labels) {
      const existing = await run.tx.labelOverride.findFirst({ where: { locale: l.locale, key: l.key } });
      const plan = planAction(existing ? { text: existing.text } : null, { text: l.text });
      run.items.push({ section: 'labels', key: `${l.locale}:${l.key}`, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const id = existing?.id ?? uuidv7();
      if (existing) await run.tx.labelOverride.update({ where: { id }, data: { text: l.text, updatedBy: run.userId } });
      else await run.tx.labelOverride.create({ data: { id, tenantId: run.change.tenantId, locale: l.locale, key: l.key, text: l.text, updatedBy: run.userId } });
      await run.change.history({
        entity: 'LabelOverride',
        entityId: id,
        version: 0,
        action: 'IMPORTED',
        before: existing ? { locale: existing.locale, key: existing.key, text: existing.text } : null,
        after: { locale: l.locale, key: l.key, text: l.text },
      });
    }
  }

  private async badgeTemplates(run: Run): Promise<void> {
    for (const b of run.bundle.badgeTemplates) {
      const existing = await run.tx.badgeTemplate.findFirst({ where: { name: b.name } });
      const next = { paper: b.paper, copies: b.copies, definition: b.definition, isDefault: b.isDefault || (existing?.isDefault ?? false) };
      const plan = planAction(
        existing ? { paper: existing.paper, copies: existing.copies, definition: existing.definition, isDefault: existing.isDefault } : null,
        next,
      );
      run.items.push({ section: 'badgeTemplates', key: b.name, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const tx = run.tx;
      const anyDefault = await tx.badgeTemplate.findFirst({ where: { isDefault: true } });
      // One default per tenant (partial unique index): clear the old default first. The first
      // template of a tenant becomes the default, as in BadgeTemplatesService.create.
      const makeDefault = next.isDefault || !anyDefault;
      if (makeDefault && anyDefault && anyDefault.name !== b.name) {
        await tx.badgeTemplate.update({ where: { id: anyDefault.id }, data: { isDefault: false } });
      }
      const id = existing?.id ?? uuidv7();
      const version = (existing?.version ?? 0) + 1;
      const data = {
        paper: b.paper,
        copies: b.copies,
        definition: b.definition as unknown as Prisma.InputJsonValue,
        isDefault: makeDefault,
        isActive: true,
        version,
        updatedBy: run.userId,
      };
      if (existing) await tx.badgeTemplate.update({ where: { id }, data });
      else await tx.badgeTemplate.create({ data: { id, tenantId: run.change.tenantId, name: b.name, ...data } });
      const snap = (row: { paper: string; copies: number; definition: unknown; isDefault: boolean; isActive: boolean }) => ({
        name: b.name,
        paper: row.paper,
        copies: row.copies,
        definition: row.definition,
        isDefault: row.isDefault,
        isActive: row.isActive,
      });
      await run.change.history({
        entity: 'BadgeTemplate',
        entityId: id,
        version,
        action: 'IMPORTED',
        before: existing ? snap(existing) : null,
        after: snap({ ...data, definition: b.definition }),
      });
    }
  }

  private async approvalPolicies(run: Run): Promise<void> {
    for (const p of run.bundle.approvalPolicies) {
      const existing = await run.tx.approvalPolicy.findFirst({ where: { name: p.name } });
      const next = { priority: p.priority, onFinalTimeout: p.onFinalTimeout, definition: p.definition, isActive: p.isActive };
      const plan = planAction(
        existing
          ? { priority: existing.priority, onFinalTimeout: existing.onFinalTimeout, definition: existing.definition, isActive: existing.isActive }
          : null,
        next,
      );
      run.items.push({ section: 'approvalPolicies', key: p.name, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const id = existing?.id ?? uuidv7();
      const version = (existing?.version ?? 0) + 1;
      const data = {
        priority: p.priority,
        onFinalTimeout: p.onFinalTimeout,
        definition: p.definition as unknown as Prisma.InputJsonValue,
        isActive: p.isActive,
        version,
        publishedBy: run.userId,
      };
      if (existing) await run.tx.approvalPolicy.update({ where: { id }, data });
      else await run.tx.approvalPolicy.create({ data: { id, tenantId: run.change.tenantId, name: p.name, ...data } });
      // Same snapshot as ApprovalPoliciesService: waiting visits look their version up here.
      await run.change.history({
        entity: 'ApprovalPolicy',
        entityId: id,
        version,
        action: 'IMPORTED',
        before: existing ? policySnapshot(existing) : null,
        after: policySnapshot({ name: p.name, ...next }),
      });
    }
  }

  private async types(run: Run): Promise<void> {
    for (const t of run.bundle.visitorTypes) {
      const existing = await run.tx.visitorType.findFirst({
        where: { code: t.code },
        include: {
          publishedFormVersion: { select: { version: true, definition: true } },
          approvalPolicy: { select: { name: true } },
          badgeTemplate: { select: { name: true } },
        },
      });
      const settings = {
        name: t.name,
        color: t.color,
        requiresApproval: t.requiresApproval,
        photoRequired: t.photoRequired,
        maxDurationMinutes: t.maxDurationMinutes,
        maxStayEnabled: t.maxStayEnabled,
        isActive: t.isActive,
        sortOrder: t.sortOrder,
        approvalPolicy: t.approvalPolicy,
        badgeTemplate: t.badgeTemplate,
      };
      const current = existing
        ? {
            name: existing.name,
            color: existing.color,
            requiresApproval: existing.requiresApproval,
            photoRequired: existing.photoRequired,
            maxDurationMinutes: existing.maxDurationMinutes,
            maxStayEnabled: existing.maxStayEnabled,
            isActive: existing.isActive,
            sortOrder: existing.sortOrder,
            approvalPolicy: existing.approvalPolicy?.name ?? null,
            badgeTemplate: existing.badgeTemplate?.name ?? null,
            ...(t.form ? { form: existing.publishedFormVersion?.definition ?? null } : {}),
          }
        : null;
      const plan = planAction(current, t.form ? { ...settings, form: t.form } : settings);
      run.items.push({ section: 'visitorTypes', key: t.code, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const tx = run.tx;
      const policyId = t.approvalPolicy
        ? ((await tx.approvalPolicy.findFirst({ where: { name: t.approvalPolicy }, select: { id: true } }))?.id ?? null)
        : null;
      const badgeTemplateId = t.badgeTemplate
        ? ((await tx.badgeTemplate.findFirst({ where: { name: t.badgeTemplate }, select: { id: true } }))?.id ?? null)
        : null;
      const data = {
        name: t.name,
        color: t.color,
        requiresApproval: t.requiresApproval,
        photoRequired: t.photoRequired,
        maxDurationMinutes: t.maxDurationMinutes,
        maxStayEnabled: t.maxStayEnabled,
        isActive: t.isActive,
        sortOrder: t.sortOrder,
        approvalPolicyId: policyId,
        badgeTemplateId,
      };
      const id = existing?.id ?? uuidv7();
      if (existing) await tx.visitorType.update({ where: { id }, data });
      else await tx.visitorType.create({ data: { id, tenantId: run.change.tenantId, code: t.code, ...data } });
      await run.change.history({
        entity: 'VisitorType',
        entityId: id,
        version: 0,
        action: 'IMPORTED',
        before: current ? { code: t.code, ...current, form: undefined } : null,
        after: { code: t.code, ...settings },
      });
      const formChanged = !existing || plan.fields.includes('form');
      if (formChanged) {
        const form: FormDefinition = t.form ?? DEFAULT_FORM_DEFINITION;
        await this.visitorTypes.publishInTx(
          tx,
          run.change,
          { id, code: t.code, publishedVersion: existing?.publishedFormVersion ?? null },
          form,
        );
      }
    }
  }

  private async flows(run: Run): Promise<void> {
    for (const f of run.bundle.checkinFlows) {
      const type = f.visitorType
        ? await run.tx.visitorType.findFirst({ where: { code: f.visitorType }, select: { id: true } })
        : null;
      // In a dry run a type created by this bundle does not exist yet: the flow is then new.
      const typeId = f.visitorType ? (type?.id ?? null) : null;
      const existing =
        f.visitorType && !type
          ? null
          : await run.tx.checkinFlow.findFirst({
              where: { visitorTypeId: typeId, siteId: null, gateId: null },
              orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
            });
      const next = { name: f.name, definition: f.definition, isActive: f.isActive };
      const plan = planAction(existing ? { name: existing.name, definition: existing.definition, isActive: existing.isActive } : null, next);
      run.items.push({ section: 'checkinFlows', key: f.visitorType ?? '*', ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const resolvedTypeId = f.visitorType
        ? ((await run.tx.visitorType.findFirst({ where: { code: f.visitorType }, select: { id: true } }))?.id ?? null)
        : null;
      const definitionChanged = !existing || !sameValue(existing.definition, f.definition);
      const version = existing ? existing.version + (definitionChanged ? 1 : 0) : 1;
      const id = existing?.id ?? uuidv7();
      const data = {
        name: f.name,
        definition: f.definition as unknown as Prisma.InputJsonValue,
        isActive: f.isActive,
        version,
        ...(definitionChanged ? { publishedAt: new Date(), publishedBy: run.userId } : {}),
      };
      if (existing) await run.tx.checkinFlow.update({ where: { id }, data });
      else {
        await run.tx.checkinFlow.create({
          data: { id, tenantId: run.change.tenantId, visitorTypeId: resolvedTypeId, siteId: null, gateId: null, ...data, publishedBy: run.userId },
        });
      }
      const snap = (row: { name: string; isActive: boolean; definition: unknown }) => ({
        name: row.name,
        visitorTypeId: resolvedTypeId,
        siteId: null,
        gateId: null,
        isActive: row.isActive,
        definition: row.definition,
      });
      await run.change.history({
        entity: 'CheckinFlow',
        entityId: id,
        version,
        action: 'IMPORTED',
        before: existing ? snap(existing) : null,
        after: snap(next),
      });
    }
  }

  private async notificationRules(run: Run): Promise<void> {
    for (const r of run.bundle.notificationRules) {
      const existing = await run.tx.notificationRule.findFirst({ where: { name: r.name } });
      const next = { event: r.event, recipient: r.recipient, definition: r.definition, isActive: r.isActive };
      const plan = planAction(
        existing ? { event: existing.event, recipient: existing.recipient, definition: existing.definition, isActive: existing.isActive } : null,
        next,
      );
      run.items.push({ section: 'notificationRules', key: r.name, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const id = existing?.id ?? uuidv7();
      const version = (existing?.version ?? 0) + 1;
      const data = { ...next, definition: r.definition as unknown as Prisma.InputJsonValue, version, updatedBy: run.userId };
      if (existing) await run.tx.notificationRule.update({ where: { id }, data });
      else await run.tx.notificationRule.create({ data: { id, tenantId: run.change.tenantId, name: r.name, ...data } });
      await run.change.history({
        entity: 'NotificationRule',
        entityId: id,
        version,
        action: 'IMPORTED',
        before: existing
          ? { name: existing.name, event: existing.event, recipient: existing.recipient, definition: existing.definition, isActive: existing.isActive }
          : null,
        after: { name: r.name, ...next },
      });
    }
  }

  private async notificationTemplates(run: Run): Promise<void> {
    for (const t of run.bundle.notificationTemplates) {
      const existing = await run.tx.notificationTemplate.findFirst({
        where: { event: t.event, channel: t.channel, locale: t.locale },
      });
      const next = { title: t.title, body: t.body, isActive: t.isActive };
      const plan = planAction(existing ? { title: existing.title, body: existing.body, isActive: existing.isActive } : null, next);
      run.items.push({ section: 'notificationTemplates', key: `${t.event}:${t.channel}:${t.locale}`, ...plan });
      if (!run.change || plan.action === 'UNCHANGED') continue;
      const id = existing?.id ?? uuidv7();
      const version = (existing?.version ?? 0) + 1;
      if (existing) await run.tx.notificationTemplate.update({ where: { id }, data: { ...next, version, updatedBy: run.userId } });
      else {
        await run.tx.notificationTemplate.create({
          data: { id, tenantId: run.change.tenantId, event: t.event, channel: t.channel, locale: t.locale, ...next, version, updatedBy: run.userId },
        });
      }
      await run.change.history({
        entity: 'NotificationTemplate',
        entityId: id,
        version,
        action: 'IMPORTED',
        before: existing ? { event: t.event, channel: t.channel, locale: t.locale, title: existing.title, body: existing.body, isActive: existing.isActive } : null,
        after: { event: t.event, channel: t.channel, locale: t.locale, ...next },
      });
    }
  }
}
