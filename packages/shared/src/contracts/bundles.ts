/**
 * @file contracts/bundles.ts
 * @module shared/contracts
 *
 * Configuration bundles and industry presets (ROADMAP Step 7; SYSTEM_DESIGN §5.10; ADR-034).
 * A bundle is one JSON document with a tenant's portable configuration, keyed by NATURAL keys
 * (codes and names, never row ids), so it can be imported into another tenant:
 *   settings (TENANT-scope registry overrides; sensitive keys never exported), visitor types
 *   (with their published form and the names of their approval policy / badge template),
 *   lookup lists + items, label overrides, badge templates, approval policies, notification
 *   rules and templates, and tenant-wide / visitor-type check-in flows (site- and gate-scoped
 *   flows are tied to row ids of one tenant and are not exported).
 *
 * Import is "upsert by natural key", never delete: what the bundle does not mention stays.
 * `dryRun: true` returns the plan (per item: CREATE | UPDATE | UNCHANGED) without writing.
 * Applying runs in ONE transaction with one CONFIG.BUNDLE_IMPORTED (or CONFIG.PRESET_APPLIED)
 * audit record holding counts, a `Bundle` config_history row and a config version bump.
 *
 * Routes (all `/api/v1`, config.manage):
 *   GET  /admin/config/export                       → ConfigBundle (audited CONFIG.BUNDLE_EXPORTED)
 *   POST /admin/config/import  BundleImport          → BundleImportResult
 *   GET  /admin/presets                              → { items: PresetSummary[] }
 *   POST /admin/presets/:code/apply  PresetApply     → BundleImportResult
 */
import { z } from 'zod';
import {
  APPROVAL_FINAL_TIMEOUT_ACTIONS,
  BADGE_PAPER_SIZES,
  LOOKUP_ITEM_CODE_PATTERN,
  LOOKUP_LIST_CODE_PATTERN,
  NOTIFICATION_RECIPIENT_PATTERN,
  NOTIFICATION_EVENTS,
  CONFIG_KEY_PATTERN,
} from '../config/codes.js';
import { FormDefinitionSchema } from './forms.js';
import { FlowDefinitionSchema } from './flows.js';
import { BadgeDefinitionSchema } from './badges.js';
import { LabelKeySchema, LocaleSchema } from './labels.js';
import { ApprovalPolicyDefinitionSchema } from './approvals.js';
import {
  NotificationRuleDefinitionSchema,
  NotificationTemplateUpsertSchema,
} from './notifications.js';

/** Bundle format marker and version (bumped on incompatible changes). */
export const CONFIG_BUNDLE_FORMAT = 'entrygate.config-bundle';
/** Current bundle format version. */
export const CONFIG_BUNDLE_VERSION = 1;

/** Error codes of the bundle routes. */
export const BundleErrorCode = {
  /** 400: the bundle does not validate (details list the issues). */
  BUNDLE_INVALID: 'BUNDLE_INVALID',
  /** 400: a cross-reference does not resolve (e.g. a type names a policy the bundle lacks). */
  BUNDLE_REFERENCE_MISSING: 'BUNDLE_REFERENCE_MISSING',
  /** 404: no such preset. */
  PRESET_NOT_FOUND: 'PRESET_NOT_FOUND',
} as const;
/** A bundle error code. */
export type BundleErrorCode = (typeof BundleErrorCode)[keyof typeof BundleErrorCode];

const TypeCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/);

/** A visitor type in a bundle. */
export const BundleVisitorTypeSchema = z.object({
  code: TypeCode,
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  requiresApproval: z.boolean().default(false),
  photoRequired: z.boolean().default(true),
  maxDurationMinutes: z.number().int().min(15).max(1440).default(240),
  /** Missing in bundles exported before ADR-065: the maximum stay applied. */
  maxStayEnabled: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
  /** Published form; null = keep the existing form (or an empty form for a new type). */
  form: FormDefinitionSchema.nullable().default(null),
  /** Name of an approval policy (in this bundle or already in the tenant); null = none. */
  approvalPolicy: z.string().max(80).nullable().default(null),
  /** Name of a badge template; null = the tenant default. */
  badgeTemplate: z.string().max(80).nullable().default(null),
});

/** A lookup list in a bundle. */
export const BundleLookupListSchema = z.object({
  code: z.string().regex(LOOKUP_LIST_CODE_PATTERN),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(300).nullable().default(null),
  isActive: z.boolean().default(true),
  items: z
    .array(
      z.object({
        code: z.string().regex(LOOKUP_ITEM_CODE_PATTERN),
        label: z.string().trim().min(1).max(120),
        sortOrder: z.number().int().min(0).max(100000).default(0),
        isActive: z.boolean().default(true),
      }),
    )
    .max(500)
    .default([]),
});

/** A configuration bundle (export output, import input, preset content). */
export const ConfigBundleSchema = z.object({
  format: z.literal(CONFIG_BUNDLE_FORMAT),
  version: z.literal(CONFIG_BUNDLE_VERSION),
  exportedAt: z.iso.datetime({ offset: true }).optional(),
  /** Free text, e.g. the preset name or the source tenant's name. */
  description: z.string().max(200).optional(),
  /** TENANT-scope registry overrides; each value is checked against the key's schema on import. */
  settings: z
    .array(z.object({ key: z.string().regex(CONFIG_KEY_PATTERN), value: z.unknown() }))
    .max(500)
    .default([]),
  visitorTypes: z.array(BundleVisitorTypeSchema).max(100).default([]),
  lookups: z.array(BundleLookupListSchema).max(100).default([]),
  labels: z
    .array(
      z.object({
        locale: LocaleSchema,
        key: LabelKeySchema,
        text: z.string().trim().min(1).max(500),
      }),
    )
    .max(5000)
    .default([]),
  badgeTemplates: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        paper: z.enum(BADGE_PAPER_SIZES),
        copies: z.number().int().min(1).max(5).default(1),
        definition: BadgeDefinitionSchema,
        isDefault: z.boolean().default(false),
      }),
    )
    .max(50)
    .default([]),
  approvalPolicies: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        priority: z.number().int().min(0).max(10000).default(100),
        onFinalTimeout: z.enum(APPROVAL_FINAL_TIMEOUT_ACTIONS),
        definition: ApprovalPolicyDefinitionSchema,
        isActive: z.boolean().default(true),
      }),
    )
    .max(50)
    .default([]),
  notificationRules: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        event: z.enum(NOTIFICATION_EVENTS),
        recipient: z.string().regex(NOTIFICATION_RECIPIENT_PATTERN),
        definition: NotificationRuleDefinitionSchema,
        isActive: z.boolean().default(true),
      }),
    )
    .max(100)
    .default([]),
  notificationTemplates: z.array(NotificationTemplateUpsertSchema).max(500).default([]),
  /** Tenant-wide (visitorType null) or per visitor type check-in flows. */
  checkinFlows: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        visitorType: TypeCode.nullable().default(null),
        definition: FlowDefinitionSchema,
        isActive: z.boolean().default(true),
      }),
    )
    .max(100)
    .default([]),
});
/** A config bundle (parsed: defaults filled). */
export type ConfigBundle = z.infer<typeof ConfigBundleSchema>;
/** A config bundle as written by hand / in a preset (defaults optional). */
export type ConfigBundleInput = z.input<typeof ConfigBundleSchema>;

/** `POST /admin/config/import` body. */
export const BundleImportSchema = z.object({
  bundle: z.unknown(),
  dryRun: z.boolean().default(true),
});
/** Import body. */
export type BundleImport = z.input<typeof BundleImportSchema>;

/** `POST /admin/presets/:code/apply` body. */
export const PresetApplySchema = z.object({ dryRun: z.boolean().default(true) });

/** Sections of a bundle, in apply order. */
export const BUNDLE_SECTIONS = [
  'settings',
  'lookups',
  'labels',
  'badgeTemplates',
  'approvalPolicies',
  'visitorTypes',
  'checkinFlows',
  'notificationRules',
  'notificationTemplates',
] as const;
/** A bundle section. */
export type BundleSection = (typeof BUNDLE_SECTIONS)[number];

/** One planned change. */
export const BundlePlanItemSchema = z.object({
  section: z.enum(BUNDLE_SECTIONS),
  /** Natural key, e.g. `VENDOR`, `PURPOSE`, `en:visitor.singular`, `Host approval`. */
  key: z.string(),
  action: z.enum(['CREATE', 'UPDATE', 'UNCHANGED']),
  /** Changed top-level fields for UPDATE (names only, no values). */
  fields: z.array(z.string()).default([]),
});
/** A plan item. */
export type BundlePlanItem = z.infer<typeof BundlePlanItemSchema>;

/** Import / apply result. */
export const BundleImportResultSchema = z.object({
  dryRun: z.boolean(),
  items: z.array(BundlePlanItemSchema),
  counts: z.object({
    create: z.number().int(),
    update: z.number().int(),
    unchanged: z.number().int(),
  }),
  /** Non-fatal notes, e.g. a setting key this version does not know (skipped). */
  warnings: z.array(z.string()),
});
/** Import result. */
export type BundleImportResult = z.infer<typeof BundleImportResultSchema>;

/** `GET /admin/presets` item. */
export const PresetSummarySchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string(),
  visitorTypes: z.array(z.string()),
});
/** A preset summary. */
export type PresetSummary = z.infer<typeof PresetSummarySchema>;
