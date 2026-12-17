/**
 * @file contracts/forms.ts
 * @module shared/contracts
 *
 * Configurable visitor forms (SYSTEM_DESIGN §5.2, demo track D-contract in docs/DEMO_PLAN.md).
 *
 * An admin defines the extra fields captured for each visitor type. The definition is stored as
 * versioned JSON (`form_versions.definition`). The web app renders it with `DynamicForm`, and the
 * API validates the submitted `customData` against the SAME definition with
 * {@link buildCustomDataSchema}. Client and server therefore can never disagree on what is valid,
 * and the browser is never trusted.
 *
 * Core fields (full name, mobile, photo, host, purpose) are NOT part of the definition. They are
 * real columns that the system itself needs (search, check-out, reports).
 */
import { z } from 'zod';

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
    /**
     * `id_number`: the API stores only a masked value (last 4 chars) + an HMAC for watchlist
     * matching, never the full number (Aadhaar Act, SYSTEM_DESIGN §5.3).
     */
    sensitive: z.enum(['id_number']).optional(),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, {
    message: 'A dropdown needs at least one option',
    path: ['options'],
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
  .refine((d) => new Set(d.fields.map((f) => f.key)).size === d.fields.length, {
    message: 'Field keys must be unique',
    path: ['fields'],
  });
/** A complete form definition. */
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;

/** Indian mobile number as captured at the gate: 10 digits starting 6–9 (no +91 prefix). */
export const MobileSchema = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number');

/**
 * Builds the Zod schema that validates a visit's `customData` against a form definition.
 * Used by the web form (instant feedback) and by the API (enforcement).
 *
 * @param definition - The form version the visit is captured with.
 * @returns A strict object schema: unknown keys are rejected, so a client cannot smuggle extra
 *          data into the JSONB column.
 */
export function buildCustomDataSchema(definition: FormDefinition) {
  const shape: Record<string, z.ZodType> = {};
  for (const field of definition.fields) {
    let schema: z.ZodType;
    switch (field.type) {
      case 'number':
        schema = z.number().finite();
        break;
      case 'boolean':
        schema = z.boolean();
        break;
      case 'email':
        schema = z.email();
        break;
      case 'phone':
        schema = MobileSchema;
        break;
      case 'date':
        schema = z.iso.date();
        break;
      case 'select':
        schema = z.enum(field.options as [string, ...string[]]);
        break;
      case 'textarea':
        schema = z
          .string()
          .trim()
          .max(field.maxLength ?? 1000);
        break;
      default:
        schema = z
          .string()
          .trim()
          .max(field.maxLength ?? 200);
    }
    if (field.required) {
      // Required text must not be blank; required booleans must be present (true or false).
      if (field.type === 'text' || field.type === 'textarea') {
        schema = (schema as z.ZodString).min(1, `${field.label} is required`);
      }
      shape[field.key] = schema;
    } else {
      // Optional fields accept "absent", null or an empty string from the form.
      shape[field.key] = schema.or(z.literal('')).nullish();
    }
  }
  return z.strictObject(shape);
}
