/**
 * @file lib/customData.ts
 * @module web/lib
 *
 * Helpers for the answers of a configurable visitor form: the initial value, cleaning before
 * submit and validation with the SHARED `buildCustomDataSchema` (the API runs the same schema, so
 * the guard sees the server's verdict before pressing the button).
 */
import {
  buildCustomDataSchema,
  type FormDefinition,
  type FormField,
  type FormRuleContext,
} from '@entrygate/shared';

/** Per-field error message keys (the form maps them to labels). */
export type CustomDataErrorKind =
  'required' | 'phone' | 'email' | 'number' | 'select' | 'date' | 'invalid';

/** Validation result: cleaned data when valid, otherwise a map of field key → error kind. */
export type CustomDataResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; errors: Record<string, CustomDataErrorKind> };

/** Is this value "nothing entered"? */
export function isEmptyAnswer(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * The starting answers: booleans start as `false` (a required yes/no must always be present),
 * everything else empty. Optionally pre-filled from a repeat visitor's last answers.
 *
 * @param definition - The form version being shown.
 * @param previous - Last answers of the visitor for this type (only keys that still exist).
 */
export function initialCustomData(
  definition: FormDefinition,
  previous?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of definition.fields) {
    const prev = previous?.[f.key];
    if (!isEmptyAnswer(prev)) out[f.key] = prev;
    else if (f.type === 'boolean') out[f.key] = false;
  }
  return out;
}

/** Drops empty answers so optional blanks are not sent (the schema also accepts them). */
export function cleanCustomData(
  definition: FormDefinition,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of definition.fields) {
    const v = data[f.key];
    if (!isEmptyAnswer(v)) out[f.key] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

function kindFor(field: FormField, value: unknown): CustomDataErrorKind {
  if (isEmptyAnswer(value)) return 'required';
  switch (field.type) {
    case 'phone':
      return 'phone';
    case 'email':
      return 'email';
    case 'number':
      return 'number';
    case 'select':
      return 'select';
    case 'date':
      return 'date';
    default:
      return 'invalid';
  }
}

/**
 * Validates answers against the form definition with the shared schema.
 *
 * @param definition - The published form version.
 * @param data - Raw answers from the form.
 * @param context - Visit facts for `visit.*` show-if rules (type, site, gate codes, purpose); pass
 *   the same values the API will see.
 * @returns The cleaned data (hidden fields dropped, like the server does), or one error kind per
 *   failing field.
 */
export function validateCustomData(
  definition: FormDefinition,
  data: Record<string, unknown>,
  context: FormRuleContext = {},
): CustomDataResult {
  const cleaned = cleanCustomData(definition, data);
  const parsed = buildCustomDataSchema(definition, context).safeParse(cleaned);
  // `parsed.data` holds only the visible fields' answers: the server stores exactly this.
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Record<string, CustomDataErrorKind> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? '');
    const field = definition.fields.find((f) => f.key === key);
    if (field && !errors[key]) errors[key] = kindFor(field, cleaned[key]);
  }
  return { ok: false, errors };
}
