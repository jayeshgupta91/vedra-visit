/**
 * @file contracts/visitor-identifier.ts
 * @module shared/contracts
 *
 * Configurable visitor identifier (ADR-024). A tenant admin chooses the one value that identifies
 * a visitor across visits: mobile number (default), email, a government ID number, or a custom
 * code (employee code, student ID, vendor pass no.). When the same person returns, the guard
 * enters that value and the API returns the stored profile (name, photo, last answers) for
 * pre-filling.
 *
 * Client and server use the SAME {@link normalizeVisitorIdentifier}, so "98765 43210" and
 * "+91 9876543210" match the same visitor, and the browser is never trusted (the API re-runs it).
 *
 * Privacy: an ID_NUMBER identifier is never stored in full. The API stores only its HMAC (for
 * matching) plus a masked form (last 4) for display, like the `sensitive: 'id_number'` form field.
 *
 * Until Config Core (ROADMAP Step 2) exists, the setting lives in `tenants.settings.visitorIdentifier`
 * and moves into the config registry in Step 2.
 */
import { z } from 'zod';
import { MobileSchema } from './forms.js';

/** The kinds of identifier an admin can choose. */
export const VISITOR_IDENTIFIER_TYPES = ['MOBILE', 'EMAIL', 'ID_NUMBER', 'CUSTOM'] as const;
/** An identifier kind, e.g. `'MOBILE'`. */
export type VisitorIdentifierType = (typeof VISITOR_IDENTIFIER_TYPES)[number];

/** Max length of the raw value a guard can type (also caps the cost of a custom pattern). */
export const VISITOR_IDENTIFIER_MAX_LENGTH = 40;

/**
 * Tenant setting: how visitors are identified.
 * `PUT /admin/settings/visitor-identifier` (config.manage) and `GET /settings/visitor-identifier`
 * (any signed-in user; the guard needs it to render the first check-in screen).
 */
export const VisitorIdentifierConfigSchema = z
  .object({
    type: z.enum(VISITOR_IDENTIFIER_TYPES),
    /** Label on the guard's first screen, e.g. "Mobile number", "Employee code". */
    label: z.string().trim().min(1).max(40),
    /** Optional hint under the input, e.g. "As printed on the vendor pass". */
    helpText: z.string().trim().max(120).optional(),
    /**
     * CUSTOM only: a regular expression the normalised value must fully match, e.g. `^EMP\d{4}$`.
     * Checked against at most {@link VISITOR_IDENTIFIER_MAX_LENGTH} characters.
     */
    pattern: z.string().min(1).max(100).optional(),
    /** CUSTOM only: upper-case the value before matching (default true: "emp0042" = "EMP0042"). */
    uppercase: z.boolean().default(true),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.pattern !== undefined) {
      if (cfg.type !== 'CUSTOM') {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: 'Only a CUSTOM identifier can have a pattern',
        });
        return;
      }
      try {
        new RegExp(cfg.pattern);
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: 'Not a valid regular expression',
        });
      }
    }
  });
/** The visitor identifier setting. */
export type VisitorIdentifierConfig = z.infer<typeof VisitorIdentifierConfigSchema>;

/** Used when a tenant has never changed the setting. Keeps the original mobile-number behaviour. */
export const DEFAULT_VISITOR_IDENTIFIER: VisitorIdentifierConfig = {
  type: 'MOBILE',
  label: 'Mobile number',
  uppercase: true,
};

/** Result of {@link normalizeVisitorIdentifier}. */
export type NormalizedIdentifier = { ok: true; value: string } | { ok: false; message: string };

/**
 * Turns what the guard typed into the canonical value used for matching.
 * - MOBILE: drops spaces/dashes and a leading +91 / 91 / 0, then must be a valid Indian mobile.
 * - EMAIL: trimmed and lower-cased, must look like an email.
 * - ID_NUMBER: upper-cased, spaces/dashes removed, 4–20 letters or digits.
 * - CUSTOM: trimmed, inner spaces removed, upper-cased if configured, then `pattern` (if any).
 *
 * @param cfg - The tenant's identifier setting.
 * @param raw - The value as typed.
 * @returns The canonical value, or a message to show under the input.
 */
export function normalizeVisitorIdentifier(
  cfg: VisitorIdentifierConfig,
  raw: string,
): NormalizedIdentifier {
  const input = raw.trim();
  if (input.length === 0) return { ok: false, message: `${cfg.label} is required` };
  if (input.length > VISITOR_IDENTIFIER_MAX_LENGTH)
    return { ok: false, message: `${cfg.label} is too long` };

  switch (cfg.type) {
    case 'MOBILE': {
      let digits = input.replace(/[\s-]/g, '').replace(/^\+?91(?=\d{10}$)/, '');
      if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
      return MobileSchema.safeParse(digits).success
        ? { ok: true, value: digits }
        : { ok: false, message: 'Enter a valid 10-digit mobile number' };
    }
    case 'EMAIL': {
      const email = input.toLowerCase();
      return z.email().safeParse(email).success
        ? { ok: true, value: email }
        : { ok: false, message: 'Enter a valid email address' };
    }
    case 'ID_NUMBER': {
      const id = input.replace(/[\s-]/g, '').toUpperCase();
      return /^[A-Z0-9]{4,20}$/.test(id)
        ? { ok: true, value: id }
        : { ok: false, message: 'Use 4–20 letters or digits' };
    }
    case 'CUSTOM': {
      let value = input.replace(/\s+/g, '');
      if (cfg.uppercase) value = value.toUpperCase();
      if (cfg.pattern !== undefined && !new RegExp(`^(?:${cfg.pattern})$`).test(value)) {
        return { ok: false, message: cfg.helpText ?? `${cfg.label} is not in the expected format` };
      }
      return { ok: true, value };
    }
  }
}

/**
 * Masked form for screens and lists. ID numbers show only the last 4; other kinds show as-is
 * (mobile masking in lists is done by the API's existing masking helper).
 *
 * @param type  - Identifier kind.
 * @param value - Canonical value.
 */
export function maskVisitorIdentifier(type: VisitorIdentifierType, value: string): string {
  return type === 'ID_NUMBER'
    ? `${'x'.repeat(Math.max(0, value.length - 4))}${value.slice(-4)}`
    : value;
}

/** `GET /visitors/lookup?identifier=` query. `?mobile=` stays accepted as an alias. */
export const VisitorLookupQuerySchema = z.object({
  identifier: z.string().trim().min(1).max(VISITOR_IDENTIFIER_MAX_LENGTH),
});
/** Lookup query. */
export type VisitorLookupQuery = z.infer<typeof VisitorLookupQuerySchema>;

/** Identifier info returned on a found visitor (lookup response `visitor.identifier`). */
export const VisitorIdentifierInfoSchema = z.object({
  type: z.enum(VISITOR_IDENTIFIER_TYPES),
  /** Safe to show: masked for ID_NUMBER. */
  display: z.string(),
});
/** Identifier of a stored visitor. */
export type VisitorIdentifierInfo = z.infer<typeof VisitorIdentifierInfoSchema>;
