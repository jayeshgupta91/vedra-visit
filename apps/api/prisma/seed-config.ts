/**
 * @file prisma/seed-config.ts
 * @module api/prisma
 *
 * Default configuration for the demo tenant (ROADMAP Steps 2, 3 and 5; ADR-029), called by
 * seed.ts after seedVisits() so the visitor types exist. Everything here is equivalent to the
 * behaviour the demo-track code has hard-coded today, so seeding it changes nothing visible:
 *   - lookup lists ID_TYPE, DEPARTMENT, PURPOSE, VEHICLE_TYPE, MATERIAL;
 *   - the default badge template "Standard badge" (A6, the blocks BadgeCard.tsx prints);
 *   - a tenant default check-in flow plus one per visitor type, matching the fixed web steps
 *     (checkinFlow.ts STEP_ORDER: identifier → type → photo → details → host → review, consent on
 *     the review screen), PHOTO required per the type's photoRequired;
 *   - the approval policy "Host approval" (one HOST step, 5 min timeout, onFinalTimeout WAIT, so
 *     the guard override stays available as today), linked to the types with requiresApproval;
 *   - notification rules and PUSH / IN_APP templates (en, hi) WITHOUT personal data, from
 *     src/modules/notifications/notification-defaults.ts (shared with the defaults migration);
 *   - channel configs: free channels on, paid ones off, no secrets.
 * Registry keys (config_entries) and label overrides are NOT seeded: the registry defaults in code
 * are the defaults (§5.1 "safe defaults"); rows exist only for admin overrides. One exception
 * (ADR-047, SECURITY_PLAN A13): `auth.sessionMaxDays` = 90 for the GUARD role, because the
 * registry has no per-role defaults and shared gate devices should not ask for the password
 * every 30 days (the `session_max_age` migration adds the same row to existing tenants).
 *
 * IDEMPOTENT and RESETTING like the rest of the seed: rows are upserted on natural keys
 * (tenant+code, list+code, tenant+name, tenant+event+channel+locale, tenant+channel) and reset to
 * the seeded values. Items or rules an admin added are kept. No config_history or audit rows
 * (same reason as seed.ts: history and the audit chain record runtime changes only).
 */
import { v7 as uuidv7 } from 'uuid';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { GUARD_SESSION_MAX_DAYS } from '../src/modules/auth/auth.constants.js';
// Single source of the default rules and texts: the defaults migration is generated from it too.
import {
  DEFAULT_NOTIFICATION_RULES as RULES,
  DEFAULT_TEMPLATE_CHANNELS,
  DEFAULT_TEMPLATE_LOCALES,
  DEFAULT_TEMPLATE_TEXTS as TEMPLATE_TEXTS,
} from '../src/modules/notifications/notification-defaults.js';

/** Counts for the seed summary line. */
export interface ConfigSeedStats {
  lookupLists: number;
  lookupItems: number;
  badgeTemplates: number;
  checkinFlows: number;
  approvalPolicies: number;
  notificationRules: number;
  notificationTemplates: number;
  channels: number;
}

/** A seeded lookup list; item codes are derived from the labels (see {@link codeOf}). */
interface SeedList {
  code: string;
  name: string;
  isSystem: boolean;
  items: readonly string[];
}

/** Lookup lists. PURPOSE mirrors the purposes seed-visits.ts uses for the demo visits. */
const LOOKUP_LISTS: readonly SeedList[] = [
  {
    code: 'ID_TYPE',
    name: 'ID document types',
    isSystem: true,
    items: ['Aadhaar', 'PAN', 'Driving Licence', 'Passport', 'Voter ID'],
  },
  {
    code: 'DEPARTMENT',
    name: 'Departments',
    isSystem: true,
    items: ['Management', 'Engineering', 'Finance', 'Human Resources', 'Sales', 'Administration'],
  },
  {
    code: 'PURPOSE',
    name: 'Purposes of visit',
    isSystem: true,
    items: [
      'Business meeting',
      'Client visit',
      'Personal visit',
      'Project discussion',
      'Invoice discussion',
      'Material delivery',
      'Product demo',
      'Payment follow-up',
      'AC maintenance',
      'Electrical work',
      'Plumbing repair',
      'Network cabling',
      'Interview',
    ],
  },
  {
    code: 'VEHICLE_TYPE',
    name: 'Vehicle types',
    isSystem: false,
    items: ['Two-wheeler', 'Car', 'Van', 'Truck'],
  },
  {
    code: 'MATERIAL',
    name: 'Materials carried',
    isSystem: false,
    items: ['Laptop', 'Tools', 'Documents', 'Samples'],
  },
];

/** `Driving Licence` → `DRIVING_LICENCE` (fits the lookup_items code CHECK). */
function codeOf(label: string): string {
  return label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** The standard pass; same blocks as DEFAULT_BADGE_DEFINITION in packages/shared. */
const STANDARD_BADGE = {
  blocks: [
    { type: 'TYPE_BAND' },
    { type: 'LOGO' },
    { type: 'PHOTO' },
    { type: 'NAME' },
    { type: 'COMPANY', field: 'company' },
    { type: 'HOST' },
    { type: 'VALID_UNTIL' },
    { type: 'BADGE_NO' },
    { type: 'QR' },
    { type: 'ORG_NAME' },
  ],
};

/** Today's fixed check-in steps (§5.6 catalogue ids); MOBILE = the visitor identifier step. */
function flowDefinition(photoRequired: boolean): Prisma.InputJsonValue {
  return {
    steps: [
      { id: 'MOBILE', required: true },
      { id: 'TYPE', required: true },
      { id: 'PHOTO', required: photoRequired },
      { id: 'FORM', required: true },
      { id: 'HOST', required: true },
      { id: 'CONSENT', required: true },
      { id: 'REVIEW', required: true },
    ],
  };
}

/** Today's approval: the host decides; no automatic action on timeout (guard may override). */
const HOST_APPROVAL = {
  name: 'Host approval',
  priority: 100,
  onFinalTimeout: 'WAIT',
  definition: {
    when: null,
    autoApproveIf: null,
    steps: [{ approver: 'HOST', timeoutMinutes: 5 }],
  },
} as const;

/** Channel switches (§6.1): free channels on, paid adapters off. No secrets are seeded. */
const CHANNELS: ReadonlyArray<{ channel: string; isEnabled: boolean }> = [
  { channel: 'PUSH', isEnabled: true },
  { channel: 'IN_APP_RING', isEnabled: true },
  { channel: 'IN_APP', isEnabled: true },
  { channel: 'GUARD_CALL', isEnabled: true },
  { channel: 'CONSOLE', isEnabled: true },
  { channel: 'EMAIL', isEnabled: false },
  { channel: 'SMS', isEnabled: false },
  { channel: 'WHATSAPP', isEnabled: false },
  { channel: 'VOICE', isEnabled: false },
];

/** Canonical JSON text for comparing jsonb values (key order is not kept by jsonb). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Creates or resets the active check-in flow of one scope (type or tenant default). A changed
 * definition is published as the next version, like an admin publish would.
 */
async function upsertFlow(
  prisma: PrismaClient,
  tenantId: string,
  visitorTypeId: string | null,
  name: string,
  definition: Prisma.InputJsonValue,
): Promise<void> {
  const existing = await prisma.checkinFlow.findFirst({
    where: { tenantId, visitorTypeId, siteId: null, gateId: null, isActive: true },
  });
  if (!existing) {
    await prisma.checkinFlow.create({
      data: { id: uuidv7(), tenantId, visitorTypeId, name, definition },
    });
  } else if (canonical(existing.definition) !== canonical(definition) || existing.name !== name) {
    await prisma.checkinFlow.update({
      where: { id: existing.id },
      data: {
        name,
        definition,
        version: existing.version + 1,
        publishedAt: new Date(),
      },
    });
  }
}

/**
 * Seeds the default configuration of the demo tenant.
 * @returns counts for the seed summary line.
 */
export async function seedConfig(prisma: PrismaClient, tenantId: string): Promise<ConfigSeedStats> {
  // Registry overrides (ADR-032): the demo runs on the registry defaults, so a re-seed removes
  // any override saved in Config Studio during a rehearsal (config_history keeps the record;
  // it is append-only and not touched). The version bump makes running APIs reload their cache.
  const cleared = await prisma.configEntry.deleteMany({ where: { tenantId } });
  // A13: guards' shared gate devices keep a sign-in for 90 days (default 30), as a ROLE override.
  const guardRole = await prisma.role.findFirst({ where: { tenantId, code: 'GUARD' }, select: { id: true } });
  if (guardRole) {
    await prisma.configEntry.create({
      data: {
        id: uuidv7(),
        tenantId,
        key: 'auth.sessionMaxDays',
        scopeType: 'ROLE',
        scopeId: guardRole.id,
        value: GUARD_SESSION_MAX_DAYS,
      },
    });
  }
  if (cleared.count > 0 || guardRole) {
    await prisma.tenant.update({ where: { id: tenantId }, data: { configVersion: { increment: 1 } } });
  }

  // Lookup lists and items.
  for (const list of LOOKUP_LISTS) {
    const row = await prisma.lookupList.upsert({
      where: { tenantId_code: { tenantId, code: list.code } },
      update: { name: list.name, isSystem: list.isSystem, isActive: true },
      create: { id: uuidv7(), tenantId, code: list.code, name: list.name, isSystem: list.isSystem },
    });
    for (const [i, label] of list.items.entries()) {
      const code = codeOf(label);
      const sortOrder = (i + 1) * 10;
      await prisma.lookupItem.upsert({
        where: { listId_code: { listId: row.id, code } },
        update: { label, sortOrder, isActive: true },
        create: { id: uuidv7(), tenantId, listId: row.id, code, label, sortOrder },
      });
    }
  }

  // Default badge template: exactly one default per tenant (partial unique index).
  await prisma.badgeTemplate.updateMany({
    where: { tenantId, isDefault: true, name: { not: 'Standard badge' } },
    data: { isDefault: false },
  });
  await prisma.badgeTemplate.upsert({
    where: { tenantId_name: { tenantId, name: 'Standard badge' } },
    update: { paper: 'A6', copies: 1, definition: STANDARD_BADGE, isDefault: true, isActive: true },
    create: {
      id: uuidv7(),
      tenantId,
      name: 'Standard badge',
      paper: 'A6',
      copies: 1,
      definition: STANDARD_BADGE,
      isDefault: true,
    },
  });

  // Approval policy equivalent to today's requiresApproval behaviour.
  const policy = await prisma.approvalPolicy.upsert({
    where: { tenantId_name: { tenantId, name: HOST_APPROVAL.name } },
    update: {
      priority: HOST_APPROVAL.priority,
      onFinalTimeout: HOST_APPROVAL.onFinalTimeout,
      definition: HOST_APPROVAL.definition,
      isActive: true,
    },
    create: {
      id: uuidv7(),
      tenantId,
      name: HOST_APPROVAL.name,
      priority: HOST_APPROVAL.priority,
      onFinalTimeout: HOST_APPROVAL.onFinalTimeout,
      definition: HOST_APPROVAL.definition,
    },
  });

  // Check-in flows: tenant default + one per visitor type; approval types link the policy.
  await upsertFlow(prisma, tenantId, null, 'Default check-in', flowDefinition(true));
  const types = await prisma.visitorType.findMany({ where: { tenantId } });
  for (const t of types) {
    await upsertFlow(prisma, tenantId, t.id, `${t.name} check-in`, flowDefinition(t.photoRequired));
    await prisma.visitorType.update({
      where: { id: t.id },
      data: { approvalPolicyId: t.requiresApproval ? policy.id : null },
    });
  }

  // Notification rules, templates and channels.
  for (const rule of RULES) {
    await prisma.notificationRule.upsert({
      where: { tenantId_name: { tenantId, name: rule.name } },
      update: { event: rule.event, recipient: rule.recipient, definition: rule.definition, isActive: true },
      create: { id: uuidv7(), tenantId, ...rule },
    });
  }
  for (const [event, byLocale] of Object.entries(TEMPLATE_TEXTS)) {
    for (const channel of DEFAULT_TEMPLATE_CHANNELS) {
      for (const locale of DEFAULT_TEMPLATE_LOCALES) {
        const text = byLocale[locale];
        await prisma.notificationTemplate.upsert({
          where: { tenantId_event_channel_locale: { tenantId, event, channel, locale } },
          update: { ...text, isActive: true },
          create: { id: uuidv7(), tenantId, event, channel, locale, ...text },
        });
      }
    }
  }
  for (const c of CHANNELS) {
    await prisma.channelConfig.upsert({
      where: { tenantId_channel: { tenantId, channel: c.channel } },
      update: { isEnabled: c.isEnabled },
      create: { id: uuidv7(), tenantId, channel: c.channel, isEnabled: c.isEnabled },
    });
  }

  const [lookupLists, lookupItems, badgeTemplates, checkinFlows, approvalPolicies, notificationRules, notificationTemplates, channels] =
    await Promise.all([
      prisma.lookupList.count({ where: { tenantId } }),
      prisma.lookupItem.count({ where: { tenantId } }),
      prisma.badgeTemplate.count({ where: { tenantId } }),
      prisma.checkinFlow.count({ where: { tenantId, isActive: true } }),
      prisma.approvalPolicy.count({ where: { tenantId } }),
      prisma.notificationRule.count({ where: { tenantId } }),
      prisma.notificationTemplate.count({ where: { tenantId } }),
      prisma.channelConfig.count({ where: { tenantId } }),
    ]);
  return {
    lookupLists,
    lookupItems,
    badgeTemplates,
    checkinFlows,
    approvalPolicies,
    notificationRules,
    notificationTemplates,
    channels,
  };
}
