/**
 * @file contracts/forms.ts
 * @module shared/contracts
 *
 * Configurable visitor forms (SYSTEM_DESIGN §5.4, demo track D-contract in docs/DEMO_PLAN.md,
 * ROADMAP Step 3).
 *
 * An admin defines the extra fields captured for each visitor type. The definition is stored as
 * versioned JSON (`form_versions.definition`). The web app renders it with `DynamicForm`, and the
 * API validates the submitted `customData` against the SAME definition with
 * {@link buildCustomDataSchema}. Client and server therefore can never disagree on what is valid,
 * and the browser is never trusted.
 *
 * Show-if rules (Step 3): a field may carry `showIf`, a whitelisted json-logic rule over the
 * form's own answers (`form.<key>`) and the visit facts (`visit.typeCode/siteCode/gateCode/
 * purpose`). A hidden field is neither validated nor stored, on BOTH sides: the schema drops its
 * answer. Visibility is computed by {@link visibleFormFieldKeys}, which the web uses to render.
 *
 * Core fields (full name, mobile, photo, host, purpose) are NOT part of the definition. They are
 * real columns that the system itself needs (search, check-out, reports).
 */
import { z } from 'zod';
import { type RuleData, ruleMatches, validateRule } from '../rules/json-logic.js';

/** Field types supported by the form builder (demo set; `image`/`signature` come later). */
export const FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'phone',
  'email',
  'select',
  'date',
  'boolean',
] as const;
/** A form field type, e.g. `'select'`. */
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** Longest accepted custom regex for a text field (bounds the cost of matching). */
export const FORM_PATTERN_MAX_LENGTH = 200;

/** One configurable field of a visitor form. */
export const FormFieldSchema = z
  .object({
    /** Stable key inside `customData`, camelCase. Never reused for a different meaning. */
    key: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/, 'Use camelCase letters and digits'),
    /** Label shown to the guard. */
    label: z.string().trim().min(1).max(80),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean().default(false),
    /** Choices for `select`. */
    options: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    placeholder: z.string().max(120).optional(),
    helpText: z.string().max(200).optional(),
    /** Text/textarea maximum length (default 200 / 1000). */
    maxLength: z.number().int().min(1).max(2000).optional(),
    /** Text/textarea minimum length (only checked when an answer is given). */
    minLength: z.number().int().min(1).max(2000).optional(),
    /**
     * Text only: a regular expression the whole answer must match, e.g. `^[A-Z]{2}\d{4}$`.
     * Checked after trimming; at most {@link FORM_PATTERN_MAX_LENGTH} characters.
     */
    pattern: z.string().min(1).max(FORM_PATTERN_MAX_LENGTH).optional(),
    /** Message shown when `pattern` does not match. */
    patternMessage: z.string().trim().max(120).optional(),
    /** Number only: smallest / largest accepted value. */
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    /**
     * Show-if rule (SYSTEM_DESIGN §5.5): the field is shown, validated and stored only while the
     * rule is true. Variables: `form.<otherFieldKey>`, `visit.typeCode|siteCode|gateCode|purpose`.
     * Absent = always shown.
     */
    showIf: z.unknown().optional(),
    /**
     * `id_number`: the API stores only a masked value (last 4 chars) + an HMAC for watchlist
     * matching, never the full number (Aadhaar Act, SYSTEM_DESIGN §5.3).
     */
    sensitive: z.enum(['id_number']).optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type === 'select' && (f.options?.length ?? 0) === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'A dropdown needs at least one option',
      });
    }
    if (f.pattern !== undefined) {
      if (f.type !== 'text') {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: 'Only a text field can have a pattern',
        });
      } else {
        try {
          new RegExp(f.pattern);
        } catch {
          ctx.addIssue({
            code: 'custom',
            path: ['pattern'],
            message: 'Not a valid regular expression',
          });
        }
      }
    }
    if ((f.min !== undefined || f.max !== undefined) && f.type !== 'number') {
      ctx.addIssue({
        code: 'custom',
        path: ['min'],
        message: 'Only a number field can have min/max',
      });
    }
    if (f.min !== undefined && f.max !== undefined && f.min > f.max) {
      ctx.addIssue({ code: 'custom', path: ['max'], message: 'Max must not be below min' });
    }
    if (f.minLength !== undefined && f.maxLength !== undefined && f.minLength > f.maxLength) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxLength'],
        message: 'Max length must not be below min length',
      });
    }
  });
/** One configurable field of a visitor form. */
export type FormField = z.infer<typeof FormFieldSchema>;

/** A complete form definition (the content of one form version). */
export const FormDefinitionSchema = z
  .object({
    fields: z.array(FormFieldSchema).max(40),
    /** Consent text the visitor accepts (DPDP). The API stores its hash per visit. */
    consentText: z.string().trim().min(1).max(1000),
  })
  .superRefine((d, ctx) => {
    const keys = d.fields.map((f) => f.key);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'Field keys must be unique' });
    }
    // Show-if rules may only use whitelisted operators and variables (guardrail §5.11): the
    // other fields of this form and the visit facts. A field cannot depend on itself.
    d.fields.forEach((f, i) => {
      if (f.showIf === undefined || f.showIf === null) return;
      const issues = validateRule(f.showIf, {
        context: 'FORM',
        formKeys: keys.filter((k) => k !== f.key),
      });
      for (const issue of issues) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', i, 'showIf', ...(issue.path ? issue.path.split('.') : [])],
          message: issue.message,
        });
      }
    });
  });
/** A complete form definition. */
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;

/** Indian mobile number as captured at the gate: 10 digits starting 6–9 (no +91 prefix). */
export const MobileSchema = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number');

/**
 * Visit facts a show-if rule may read (`visit.*`). The guard's screen and the API must pass the
 * same values: the chosen type code, the site and gate codes of the device, and the purpose.
 */
export interface FormRuleContext {
  visit?: {
    typeCode?: string | null;
    siteCode?: string | null;
    gateCode?: string | null;
    purpose?: string | null;
  };
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * Which fields are visible for the given answers. Hidden fields count as unanswered for the
 * rules of other fields, so the computation repeats until it is stable (a field hidden because
 * another field is hidden). A rule that cannot be evaluated shows the field (fail-safe: the guard
 * can still fill it in; the server validates it).
 *
 * @param definition - The form version.
 * @param answers    - Current answers (raw).
 * @param context    - Visit facts for `visit.*` variables.
 * @returns Keys of the visible fields, in form order.
 */
export function visibleFormFieldKeys(
  definition: FormDefinition,
  answers: Record<string, unknown>,
  context: FormRuleContext = {},
): string[] {
  let visible = new Set(definition.fields.map((f) => f.key));
  if (!definition.fields.some((f) => f.showIf !== undefined && f.showIf !== null)) {
    return [...visible];
  }
  for (let round = 0; round <= definition.fields.length; round += 1) {
    const form: Record<string, unknown> = {};
    for (const key of visible) if (!isEmpty(answers[key])) form[key] = answers[key];
    const data: RuleData = { form, visit: { ...context.visit } };
    const next = new Set<string>();
    for (const f of definition.fields) {
      let shown: boolean;
      try {
        shown = ruleMatches(f.showIf, data);
      } catch {
        // A rule that cannot be evaluated shows the field (never hide data silently).
        shown = true;
      }
      if (shown) next.add(f.key);
    }
    const stable = next.size === visible.size && [...next].every((k) => visible.has(k));
    visible = next;
    if (stable) break;
  }
  return definition.fields.map((f) => f.key).filter((k) => visible.has(k));
}

/** The value schema of one field (without required/optional handling). */
function fieldSchema(field: FormField): z.ZodType {
  switch (field.type) {
    case 'number': {
      let s = z.number().finite();
      if (field.min !== undefined) s = s.min(field.min, `${field.label}: at least ${field.min}`);
      if (field.max !== undefined) s = s.max(field.max, `${field.label}: at most ${field.max}`);
      return s;
    }
    case 'boolean':
      return z.boolean();
    case 'email':
      return z.email();
    case 'phone':
      return MobileSchema;
    case 'date':
      return z.iso.date();
    case 'select':
      return z.enum(field.options as [string, ...string[]]);
    case 'textarea':
    case 'text':
    default: {
      const maxLength = field.maxLength ?? (field.type === 'textarea' ? 1000 : 200);
      let s = z.string().trim().max(maxLength);
      if (field.minLength !== undefined) {
        // Only checked on a given answer: an optional blank is handled by the caller.
        s = s.refine((v) => v === '' || v.length >= (field.minLength ?? 0), {
          message: `${field.label}: at least ${field.minLength} characters`,
        });
      }
      if (field.pattern !== undefined && field.type === 'text') {
        const re = new RegExp(`^(?:${field.pattern})$`);
        // Zod runs this check even when max() already failed. An over-long answer is refused
        // anyway, so the pattern is not run on it: a backtracking pattern on a huge text (the
        // body limit is megabytes) would block the API for everybody.
        s = s.refine((v) => v === '' || v.length > maxLength || re.test(v), {
          message: field.patternMessage ?? `${field.label} is not in the expected format`,
        });
      }
      return s;
    }
  }
}

/**
 * The form definition to validate a stored visit's answers with when some ID-number answers are
 * unchanged. ID numbers are stored masked (`XXXXXXXX1234`), so the stored value cannot satisfy
 * the field's own pattern, length or type; it was checked when it was captured. Those fields
 * become plain text here; `required`, `showIf` and every other field stay as they are.
 *
 * @param definition    - The visit's form version.
 * @param unchangedKeys - Keys whose answer is still the stored masked TEXT.
 * @returns A definition for {@link buildCustomDataSchema} only (never to be stored or shown).
 */
export function definitionForStoredAnswers(
  definition: FormDefinition,
  unchangedKeys: ReadonlySet<string>,
): FormDefinition {
  return {
    ...definition,
    fields: definition.fields.map((f) =>
      f.sensitive === 'id_number' && unchangedKeys.has(f.key)
        ? {
            key: f.key,
            label: f.label,
            required: f.required,
            sensitive: f.sensitive,
            ...(f.showIf !== undefined ? { showIf: f.showIf } : {}),
            // The longest length any field allows: masking keeps the captured length.
            type: 'textarea' as const,
            maxLength: 2000,
          }
        : f,
    ),
  };
}

/** The strict object schema of a set of fields (required fields enforced). */
function objectSchema(fields: readonly FormField[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const field of fields) {
    let schema = fieldSchema(field);
    if (field.required) {
      // Required text must not be blank; required booleans must be present (true or false).
      if (field.type === 'text' || field.type === 'textarea') {
        schema = schema.refine((v) => typeof v === 'string' && v.length >= 1, {
          message: `${field.label} is required`,
        });
      }
      shape[field.key] = schema;
    } else {
      // Optional fields accept "absent", null or an empty string from the form.
      shape[field.key] = schema.or(z.literal('')).nullish();
    }
  }
  return z.strictObject(shape);
}

/**
 * Builds the Zod schema that validates a visit's `customData` against a form definition.
 * Used by the web form (instant feedback) and by the API (enforcement).
 *
 * Unknown keys are rejected, so a client cannot smuggle extra data into the JSONB column.
 * Fields hidden by their `showIf` rule are dropped from the input before validation (never
 * validated, never stored), so client and server agree as long as they pass the same `context`.
 *
 * @param definition - The form version the visit is captured with.
 * @param context    - Visit facts for `visit.*` show-if variables (ignored without rules).
 * @returns A schema whose output contains only the visible fields' answers.
 */
export function buildCustomDataSchema(
  definition: FormDefinition,
  context: FormRuleContext = {},
): z.ZodType<Record<string, unknown>> {
  const hasRules = definition.fields.some((f) => f.showIf !== undefined && f.showIf !== null);
  if (!hasRules) return objectSchema(definition.fields);
  const allKeys = new Set(definition.fields.map((f) => f.key));
  return z.record(z.string(), z.unknown()).transform((raw, ctx) => {
    const visible = new Set(visibleFormFieldKeys(definition, raw, context));
    const input: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      // Unknown keys stay in so the strict schema reports them; hidden known keys are dropped.
      if (!allKeys.has(key) || visible.has(key)) input[key] = value;
    }
    const parsed = objectSchema(definition.fields.filter((f) => visible.has(f.key))).safeParse(
      input,
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      }
      return z.NEVER;
    }
    return parsed.data;
  });
}
