/**
 * @file features/studio/studioModel.ts
 * @module web/features/studio
 *
 * Pure helpers of the Config Studio screens (no React): reading the value of an admin-config item,
 * deciding whether an override is set at the scope being edited, grouping registry keys for the
 * generated settings page, and the JSON diff the history tab shows ("before / after"). Unit
 * tested in studioModel.spec.ts.
 */
import {
  CONFIG_CATEGORIES,
  CONFIG_REGISTRY,
  type ConfigAdminItem,
  type ConfigCategory,
  type ConfigDefinition,
  type ConfigScopeType,
} from '@entrygate/shared';

/** Registry keys the generated settings page does not list (they have their own screen). */
export const SETTINGS_HIDDEN_KEYS: readonly string[] = ['visitor.identifier'];

/** The plain value of a shown value, or `undefined` for a secret (never returned by the API). */
export function shownValue(shown: ConfigAdminItem['effective']): unknown {
  return 'value' in shown ? shown.value : undefined;
}

/** True when the key is a secret that is set (`{ isSet: true }`). */
export function secretIsSet(shown: ConfigAdminItem['effective']): boolean {
  return 'isSet' in shown && shown.isSet;
}

/** Deep JSON equality (key order does not matter). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => k in bo && jsonEqual(ao[k], bo[k]));
}

/**
 * Where the effective value of an item comes from relative to the scope being edited.
 *  - `default`:   no override anywhere in the chain (the registry default)
 *  - `here`:      an override exists at exactly the edited scope
 *  - `inherited`: an override from another scope (`label` names it)
 */
export type SourceKind =
  | { kind: 'default' }
  | { kind: 'here' }
  | { kind: 'inherited'; scopeType: ConfigScopeType; label: string };

/**
 * Classifies the source of an item.
 *
 * @param item  - One row of `GET /admin/config`.
 * @param scope - The scope the page edits (`scopeId` absent for TENANT).
 */
export function sourceOf(
  item: ConfigAdminItem,
  scope: { scopeType: ConfigScopeType; scopeId?: string },
): SourceKind {
  if (item.source === 'DEFAULT') return { kind: 'default' };
  const src = item.source;
  const sameScope =
    src.scopeType === scope.scopeType &&
    (scope.scopeType === 'TENANT' || src.scopeId === scope.scopeId);
  if (sameScope) return { kind: 'here' };
  const row = item.overrides.find(
    (o) => o.scopeType === src.scopeType && o.scopeId === src.scopeId,
  );
  return { kind: 'inherited', scopeType: src.scopeType, label: row?.scopeLabel ?? src.scopeType };
}

/** One group of the generated settings page. */
export interface SettingsGroup {
  category: ConfigCategory;
  definitions: ConfigDefinition[];
}

/**
 * The registry keys the settings page shows for a scope, grouped by category in the registry's
 * order. Keys that cannot be overridden at that scope are left out (the API would answer 400
 * CONFIG_SCOPE_NOT_ALLOWED); `search` filters by key, label or description.
 */
export function settingsGroups(scopeType: ConfigScopeType, search = ''): SettingsGroup[] {
  const needle = search.trim().toLowerCase();
  const defs = (CONFIG_REGISTRY as readonly ConfigDefinition[]).filter(
    (d) =>
      !SETTINGS_HIDDEN_KEYS.includes(d.key) &&
      d.scopes.includes(scopeType) &&
      (!needle ||
        d.key.toLowerCase().includes(needle) ||
        d.label.toLowerCase().includes(needle) ||
        d.description.toLowerCase().includes(needle)),
  );
  return CONFIG_CATEGORIES.map((category) => ({
    category,
    definitions: defs.filter((d) => d.category === category),
  })).filter((g) => g.definitions.length > 0);
}

/** One changed value in a before/after comparison. */
export interface DiffRow {
  /** Dotted path inside the JSON value; empty for a plain value. */
  path: string;
  before: unknown;
  after: unknown;
}

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0 && prefix) out.set(prefix, value);
    for (const [k, v] of entries) flatten(v, prefix ? `${prefix}.${k}` : k, out);
    return;
  }
  out.set(prefix, value);
}

/**
 * Lists what differs between two JSON values, one row per changed leaf (objects are walked,
 * arrays are compared as a whole). A `null` side (created / deleted) shows every leaf of the other.
 */
export function diffValues(before: unknown, after: unknown): DiffRow[] {
  const a = new Map<string, unknown>();
  const b = new Map<string, unknown>();
  if (before !== null && before !== undefined) flatten(before, '', a);
  if (after !== null && after !== undefined) flatten(after, '', b);
  const paths = [...new Set([...a.keys(), ...b.keys()])];
  return paths
    .filter((p) => !(a.has(p) && b.has(p) && jsonEqual(a.get(p), b.get(p))))
    .map((path) => ({ path, before: a.get(path), after: b.get(path) }));
}

/** Short display text of a JSON value (strings unquoted, objects compact, long text cut). */
export function displayJson(value: unknown): string {
  if (value === undefined) return '-';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
