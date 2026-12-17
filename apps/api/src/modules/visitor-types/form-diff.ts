/**
 * @file form-diff.ts
 * @module visitor-types
 *
 * Field-level summary of a form publish for the `CONFIG.FORM_PUBLISHED` audit record
 * (SYSTEM_DESIGN §11.2): which fields were added, removed or changed, and whether the consent
 * text changed. Form definitions are configuration, not personal data, so field settings
 * (label, type, required…) are recorded as values; the consent text is recorded only as
 * "changed" because it is long and its hash is kept on the form version anyway.
 */
import {
  AUDIT_CHANGED,
  type FormDefinition,
  type FormField,
  type JsonValue,
  canonicalJson,
} from '@entrygate/shared';
import type { AuditChange } from '../audit/audit-diff.js';

/** The audit-relevant settings of one field. */
function fieldSummary(field: FormField): JsonValue {
  const out: Record<string, JsonValue> = {
    label: field.label,
    type: field.type,
    required: field.required,
  };
  if (field.options) out.options = field.options;
  if (field.maxLength !== undefined) out.maxLength = field.maxLength;
  if (field.sensitive) out.sensitive = field.sensitive;
  return out;
}

/**
 * Compares two form definitions.
 *
 * @param before - Currently published definition (null for the first version).
 * @param after  - The definition being published.
 * @returns One change per added/removed/changed field (`fields.<key>`), `fieldOrder` when only
 *          the order changed, and `consentText` when the consent text changed.
 */
export function formDiff(before: FormDefinition | null, after: FormDefinition): AuditChange[] {
  const changes: AuditChange[] = [];
  const old = new Map((before?.fields ?? []).map((f) => [f.key, f]));
  const next = new Map(after.fields.map((f) => [f.key, f]));
  for (const [key, field] of next) {
    const prev = old.get(key);
    const to = fieldSummary(field);
    if (!prev) {
      changes.push({ field: `fields.${key}`, from: null, to });
      continue;
    }
    const from = fieldSummary(prev);
    // Placeholder/help text edits count as a change too, but are summarised by the core settings.
    if (canonicalJson(prev) !== canonicalJson(field))
      changes.push({ field: `fields.${key}`, from, to });
  }
  for (const [key, field] of old) {
    if (!next.has(key))
      changes.push({ field: `fields.${key}`, from: fieldSummary(field), to: null });
  }
  const oldOrder = (before?.fields ?? []).map((f) => f.key).filter((k) => next.has(k));
  const newOrder = after.fields.map((f) => f.key).filter((k) => old.has(k));
  if (canonicalJson(oldOrder) !== canonicalJson(newOrder)) {
    changes.push({ field: 'fieldOrder', from: oldOrder, to: newOrder });
  }
  if ((before?.consentText ?? null) !== after.consentText) {
    changes.push({
      field: 'consentText',
      from: before ? AUDIT_CHANGED : null,
      to: AUDIT_CHANGED,
    });
  }
  return changes;
}
