/**
 * @file contracts/labels.ts
 * @module shared/contracts
 *
 * Tenant label overrides and translations (SYSTEM_DESIGN §5.4 "Labels & language"). The built-in
 * dictionaries of the web app are the defaults; only overrides are stored (`label_overrides`).
 * Every screen receives them in `GET /config/snapshot` (`labels[locale][key]`).
 *
 *   GET    /admin/labels?locale=            config.manage   overrides (all locales when omitted)
 *   PUT    /admin/labels                    config.manage   set one override   CONFIG.LABEL_SET
 *   DELETE /admin/labels/:locale/:key       config.manage   back to default    CONFIG.LABEL_RESET
 * Writes are audited, written to config_history (entity LabelOverride), bump the config version
 * and send SSE `config.changed`.
 */
import { z } from 'zod';
import { LABEL_KEY_PATTERN, LOCALE_PATTERN } from '../config/codes.js';

/** Error codes. */
export const LabelErrorCode = {
  /** 404: no override for this locale + key. */
  LABEL_NOT_FOUND: 'LABEL_NOT_FOUND',
  /** 409: same text already stored. */
  LABEL_UNCHANGED: 'LABEL_UNCHANGED',
} as const;

/** A locale such as `en`, `hi`, `en-IN`. */
export const LocaleSchema = z.string().regex(LOCALE_PATTERN, 'Use a language code like en or hi');
/** A label key such as `visitor.singular`. */
export const LabelKeySchema = z
  .string()
  .min(1)
  .max(120)
  .regex(LABEL_KEY_PATTERN, 'Use dotted letters, digits and _');

/** One override. */
export const LabelOverrideSchema = z.object({
  locale: z.string(),
  key: z.string(),
  text: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  updatedByName: z.string().nullable(),
});
/** A label override. */
export type LabelOverride = z.infer<typeof LabelOverrideSchema>;

/** `GET /admin/labels` response. */
export const LabelOverrideListSchema = z.object({ items: z.array(LabelOverrideSchema) });

/** `GET /admin/labels` query. */
export const LabelListQuerySchema = z.object({ locale: LocaleSchema.optional() });

/** `PUT /admin/labels` body. Returns the stored `LabelOverride`. */
export const SetLabelSchema = z.object({
  locale: LocaleSchema,
  key: LabelKeySchema,
  text: z.string().trim().min(1).max(500),
});
/** Set-label body. */
export type SetLabel = z.infer<typeof SetLabelSchema>;
