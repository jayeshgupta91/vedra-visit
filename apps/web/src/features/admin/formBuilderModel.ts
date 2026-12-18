/**
 * @file features/admin/formBuilderModel.ts
 * @module web/features/admin
 *
 * The pure model behind the Form builder (no React): rows (a field + a stable id + "is new"),
 * add / remove / move, key generation from the label, and building + validating the publish
 * payload with the SHARED schemas (`PublishFormSchema`), so what the admin publishes is exactly
 * what the API accepts. Unit tested in formBuilderModel.spec.ts.
 *
 * Rule from the contract: a field `key` is stable and never reused for a different meaning, so
 * the key of a field that already exists in the published version is locked (`isNew === false`).
 */
import {
  PublishFormSchema,
  type FormDefinition,
  type FormField,
  type FormFieldType,
} from '@entrygate/shared';

/** One editable row of the builder. */
export interface BuilderRow {
  /** Local React key, unrelated to the field key. */
  uid: string;
  /** True for fields added in this editing session (their key may still change). */
  isNew: boolean;
  field: FormField;
}

let uidCounter = 0;
const nextUid = () => `row-${++uidCounter}`;

/** Rows for an existing published definition (all keys locked). */
export function toRows(definition: FormDefinition): BuilderRow[] {
  return definition.fields.map((field) => ({ uid: nextUid(), isNew: false, field: { ...field } }));
}

/**
 * Turns a label into a camelCase field key: "Laptop serial no." -> `laptopSerialNo`.
 * Falls back to `field` and always starts with a letter.
 */
export function keyFromLabel(label: string): string {
  const words = label
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const camel = words
    .map((w, i) =>
      i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join('')
    .replace(/[^a-zA-Z0-9]/g, '');
  const withLetter = /^[a-z]/.test(camel) ? camel : `field${camel}`;
  return (withLetter || 'field').slice(0, 40);
}

/** A key not used by any row: `serial`, `serial2`, `serial3`… */
export function uniqueKey(base: string, rows: readonly BuilderRow[], ignoreUid?: string): string {
  const used = new Set(rows.filter((r) => r.uid !== ignoreUid).map((r) => r.field.key));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base.slice(0, 37)}${n}`)) n += 1;
  return `${base.slice(0, 37)}${n}`;
}

/** Appends a new empty text field. */
export function addRow(rows: readonly BuilderRow[], type: FormFieldType = 'text'): BuilderRow[] {
  const key = uniqueKey('field', rows);
  return [
    ...rows,
    { uid: nextUid(), isNew: true, field: { key, label: '', type, required: false } },
  ];
}

/** Removes one row. */
export function removeRow(rows: readonly BuilderRow[], uid: string): BuilderRow[] {
  return rows.filter((r) => r.uid !== uid);
}

/** Moves a row one place up (`-1`) or down (`1`); no-op at the ends. */
export function moveRow(rows: readonly BuilderRow[], uid: string, delta: -1 | 1): BuilderRow[] {
  const i = rows.findIndex((r) => r.uid === uid);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= rows.length) return [...rows];
  const copy = [...rows];
  const a = copy[i];
  const b = copy[j];
  if (!a || !b) return copy;
  copy[i] = b;
  copy[j] = a;
  return copy;
}

/**
 * Changes a row's field. A new field's key follows its label until the admin edits the key by
 * hand (the key is regenerated only while it still equals the auto-generated one).
 */
export function updateRow(
  rows: readonly BuilderRow[],
  uid: string,
  changes: Partial<FormField>,
): BuilderRow[] {
  return rows.map((r) => {
    if (r.uid !== uid) return r;
    const next: FormField = { ...r.field, ...changes };
    if (r.isNew && 'label' in changes && !('key' in changes)) {
      const auto = uniqueKey(keyFromLabel(r.field.label || 'field'), rows, uid);
      if (r.field.key === auto || r.field.key.startsWith('field')) {
        next.key = uniqueKey(keyFromLabel(next.label || 'field'), rows, uid);
      }
    }
    return { ...r, field: next };
  });
}

/** Removes empty optional strings/arrays so the payload only carries what the admin set. */
function cleanField(f: FormField): FormField {
  const out: FormField = {
    key: f.key,
    label: f.label.trim(),
    type: f.type,
    required: !!f.required,
  };
  if (f.type === 'select') out.options = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (f.placeholder?.trim()) out.placeholder = f.placeholder.trim();
  if (f.helpText?.trim()) out.helpText = f.helpText.trim();
  if (f.maxLength) out.maxLength = f.maxLength;
  if (f.sensitive && f.type === 'text') out.sensitive = f.sensitive;
  // Constraints and the show-if rule are edited elsewhere (or kept as published): never drop them,
  // or opening and publishing a form would silently remove a rule an admin set earlier.
  if (f.minLength) out.minLength = f.minLength;
  if (f.pattern && f.type === 'text') {
    out.pattern = f.pattern;
    if (f.patternMessage?.trim()) out.patternMessage = f.patternMessage.trim();
  }
  if (f.type === 'number') {
    if (f.min !== undefined) out.min = f.min;
    if (f.max !== undefined) out.max = f.max;
  }
  if (f.showIf !== undefined && f.showIf !== null) out.showIf = f.showIf;
  return out;
}

/** The body of `PUT /admin/visitor-types/:id/form`. */
export function buildPublishPayload(rows: readonly BuilderRow[], consentText: string) {
  return {
    definition: { fields: rows.map((r) => cleanField(r.field)), consentText: consentText.trim() },
  };
}

/** Result of validating the builder state. */
export type BuilderValidation =
  { ok: true; definition: FormDefinition } | { ok: false; messages: string[] };

/**
 * Validates the state with the shared `PublishFormSchema`.
 *
 * @returns The parsed definition, or readable messages (`Field 2: A dropdown needs at least one option`).
 */
export function validateBuilder(
  rows: readonly BuilderRow[],
  consentText: string,
): BuilderValidation {
  const parsed = PublishFormSchema.safeParse(buildPublishPayload(rows, consentText));
  if (parsed.success) return { ok: true, definition: parsed.data.definition };
  const messages = parsed.error.issues.map((issue) => {
    const path = issue.path;
    const idx =
      path[0] === 'definition' && path[1] === 'fields' && typeof path[2] === 'number'
        ? path[2]
        : null;
    const where = idx !== null ? `#${idx + 1}` : String(path[path.length - 1] ?? '');
    return `${where}: ${issue.message}`;
  });
  return { ok: false, messages };
}
