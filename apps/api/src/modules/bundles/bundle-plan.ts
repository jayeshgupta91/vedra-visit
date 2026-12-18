/**
 * @file bundle-plan.ts
 * @module bundles
 *
 * Pure helpers of the config bundle importer (ROADMAP Step 7, ADR-034): field-level change
 * detection, plan counting, portability rules for settings, and the bundle's internal
 * consistency checks (duplicate natural keys, `USER:<id>` references). No I/O, unit-tested in
 * bundle-plan.spec.ts; BundlesService does the reads and writes.
 */
import type { BundlePlanItem, ConfigBundle } from '@entrygate/shared';

/**
 * Settings that hold row ids of one tenant: exporting them would point at nothing (or at the
 * wrong row) in another tenant, so they are neither exported nor imported.
 */
export const NON_PORTABLE_SETTINGS: ReadonlySet<string> = new Set(['approval.policyId']);

/**
 * @param key   - Registry key.
 * @param value - Its value.
 * @returns Whether the setting can travel between tenants (no row ids inside).
 */
export function isPortableSetting(key: string, value: unknown): boolean {
  if (NON_PORTABLE_SETTINGS.has(key)) return false;
  // `approval.fallbackApprover` = USER:<uuid> names a user of this tenant only.
  return !(typeof value === 'string' && value.startsWith('USER:'));
}

/** Canonical JSON (sorted keys) for comparisons that must ignore key order. */
function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
    .join(',')}}`;
}

/**
 * @param a - Value.
 * @param b - Value.
 * @returns Deep equality ignoring object key order (undefined counts as null).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/**
 * @param current - The row's current fields (null = the row does not exist).
 * @param next    - The fields the bundle sets.
 * @returns The plan action and, for UPDATE, the names of the fields that change.
 */
export function planAction(
  current: Record<string, unknown> | null,
  next: Record<string, unknown>,
): Pick<BundlePlanItem, 'action' | 'fields'> {
  if (current === null) return { action: 'CREATE', fields: [] };
  const fields = Object.keys(next).filter((k) => !sameValue(current[k], next[k]));
  return fields.length === 0 ? { action: 'UNCHANGED', fields: [] } : { action: 'UPDATE', fields };
}

/**
 * @param items - Plan items.
 * @returns How many items create, update and leave unchanged.
 */
export function countPlan(items: readonly BundlePlanItem[]): { create: number; update: number; unchanged: number } {
  const counts = { create: 0, update: 0, unchanged: 0 };
  for (const i of items) {
    if (i.action === 'CREATE') counts.create += 1;
    else if (i.action === 'UPDATE') counts.update += 1;
    else counts.unchanged += 1;
  }
  return counts;
}

/**
 * Natural keys that appear twice in one section (the second would silently overwrite the
 * first, so the bundle is refused instead).
 *
 * @param bundle - Parsed bundle.
 * @returns Messages, empty when consistent.
 */
export function duplicateKeyIssues(bundle: ConfigBundle): string[] {
  const issues: string[] = [];
  const check = (section: string, keys: string[]) => {
    const seen = new Set<string>();
    for (const k of keys) {
      if (seen.has(k)) issues.push(`${section}: "${k}" appears more than once`);
      seen.add(k);
    }
  };
  check('settings', bundle.settings.map((s) => s.key));
  check('visitorTypes', bundle.visitorTypes.map((t) => t.code));
  check('lookups', bundle.lookups.map((l) => l.code));
  for (const l of bundle.lookups) check(`lookups.${l.code}.items`, l.items.map((i) => i.code));
  check('labels', bundle.labels.map((l) => `${l.locale}:${l.key}`));
  check('badgeTemplates', bundle.badgeTemplates.map((b) => b.name));
  check('approvalPolicies', bundle.approvalPolicies.map((p) => p.name));
  check('notificationRules', bundle.notificationRules.map((r) => r.name));
  check('notificationTemplates', bundle.notificationTemplates.map((t) => `${t.event}:${t.channel}:${t.locale}`));
  check('checkinFlows', bundle.checkinFlows.map((f) => f.visitorType ?? '*'));
  if (bundle.badgeTemplates.filter((b) => b.isDefault).length > 1) {
    issues.push('badgeTemplates: more than one template is marked as the default');
  }
  return issues;
}

/**
 * Every `USER:<id>` reference in the bundle (approval steps, fallbacks, rule recipients).
 * They name users of the source tenant, so the importer checks each exists here.
 *
 * @param bundle - Parsed bundle.
 * @returns Distinct user ids (lower case).
 */
export function userReferences(bundle: ConfigBundle): string[] {
  const ids = new Set<string>();
  const add = (ref: string | null | undefined) => {
    if (ref?.startsWith('USER:')) ids.add(ref.slice(5).toLowerCase());
  };
  for (const p of bundle.approvalPolicies) {
    for (const s of p.definition.steps) {
      s.approvers.forEach(add);
      add(s.fallback);
    }
  }
  for (const r of bundle.notificationRules) add(r.recipient);
  return [...ids];
}
