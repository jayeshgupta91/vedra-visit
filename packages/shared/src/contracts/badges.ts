/**
 * @file contracts/badges.ts
 * @module shared/contracts
 *
 * Badge templates (SYSTEM_DESIGN §5.4 "Badge templates", ROADMAP Step 3/6 Badge Designer).
 * One template per tenant is the default; a visitor type may point at another
 * (`visitor_types.badge_template_id`, NULL = default).
 *
 *   GET  /admin/badge-templates               config.manage   all templates
 *   POST /admin/badge-templates               config.manage   create            CONFIG.BADGE_TEMPLATE_CREATED
 *   PUT  /admin/badge-templates/:id           config.manage   save (version+1)  CONFIG.BADGE_TEMPLATE_UPDATED
 *   POST /admin/badge-templates/:id/default   config.manage   make default      CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED
 *   POST /admin/badge-templates/:id/status    config.manage   (de)activate      CONFIG.BADGE_TEMPLATE_ACTIVATED/DEACTIVATED
 *   GET  /badge-template?visitorTypeId=       visit.checkin | visit.view   the template to print
 * Writes are audited, written to config_history (entity BadgeTemplate), bump the config version.
 * The default template cannot be deactivated (409 BADGE_TEMPLATE_IS_DEFAULT).
 */
import { z } from 'zod';
import { BADGE_BLOCK_TYPES, BADGE_PAPER_SIZES } from '../config/codes.js';

const Uuid = z.uuid();
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** Error codes. */
export const BadgeErrorCode = {
  BADGE_TEMPLATE_NOT_FOUND: 'BADGE_TEMPLATE_NOT_FOUND',
  /** 409 */
  BADGE_TEMPLATE_NAME_TAKEN: 'BADGE_TEMPLATE_NAME_TAKEN',
  /** 409: the default must stay active; make another one default first. */
  BADGE_TEMPLATE_IS_DEFAULT: 'BADGE_TEMPLATE_IS_DEFAULT',
  /** 409: making an inactive template the default. */
  BADGE_TEMPLATE_INACTIVE: 'BADGE_TEMPLATE_INACTIVE',
  /** 409: nothing changed. */
  BADGE_TEMPLATE_UNCHANGED: 'BADGE_TEMPLATE_UNCHANGED',
} as const;

/**
 * One printed block. Values are filled from the visit at print time (nothing personal is stored
 * in the template). `field` names a form field (COMPANY); `text` is fixed text (TEXT).
 */
export const BadgeBlockSchema = z
  .object({
    type: z.enum(BADGE_BLOCK_TYPES),
    field: z
      .string()
      .regex(/^[a-z][a-zA-Z0-9]{0,39}$/)
      .optional(),
    text: z.string().trim().min(1).max(120).optional(),
    /** Size of the block on the pass: S = 80 %, M, L = 125 %. */
    size: z.enum(['S', 'M', 'L']).optional(),
  })
  .refine((b) => b.type !== 'TEXT' || b.text !== undefined, {
    message: 'A text block needs its text',
    path: ['text'],
  });
/** A badge block. */
export type BadgeBlock = z.infer<typeof BadgeBlockSchema>;

/** A template definition. */
export const BadgeDefinitionSchema = z.object({
  blocks: z.array(BadgeBlockSchema).min(1).max(30),
  colors: z
    .object({
      background: HexColor.optional(),
      text: HexColor.optional(),
      accent: HexColor.optional(),
    })
    .optional(),
});
/** A template definition. */
export type BadgeDefinition = z.infer<typeof BadgeDefinitionSchema>;

/** The built-in layout: the pass as it was printed before templates were used (ADR-066). */
export const DEFAULT_BADGE_DEFINITION: BadgeDefinition = {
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

/** A template as returned. */
export const BadgeTemplateSchema = z.object({
  id: Uuid,
  name: z.string(),
  paper: z.enum(BADGE_PAPER_SIZES),
  copies: z.number().int(),
  definition: BadgeDefinitionSchema,
  isDefault: z.boolean(),
  isActive: z.boolean(),
  version: z.number().int(),
  updatedAt: z.iso.datetime({ offset: true }),
});
/** A badge template. */
export type BadgeTemplate = z.infer<typeof BadgeTemplateSchema>;

/** `GET /admin/badge-templates` response. */
export const BadgeTemplateListSchema = z.object({ items: z.array(BadgeTemplateSchema) });

/** `POST /admin/badge-templates` and `PUT /admin/badge-templates/:id` body. */
export const BadgeTemplateUpsertSchema = z.object({
  name: z.string().trim().min(1).max(80),
  paper: z.enum(BADGE_PAPER_SIZES),
  copies: z.number().int().min(1).max(5),
  definition: BadgeDefinitionSchema,
});
/** Upsert body. */
export type BadgeTemplateUpsert = z.infer<typeof BadgeTemplateUpsertSchema>;

/** `POST /admin/badge-templates/:id/status` body. */
export const BadgeTemplateStatusSchema = z.object({ isActive: z.boolean() });

/** `GET /badge-template` query. */
export const BadgeTemplateQuerySchema = z.object({ visitorTypeId: Uuid.optional() });

/**
 * `GET /badge-template` response: the type's template, else the tenant default, else the
 * built-in layout (`id: null`).
 */
export const PrintBadgeTemplateSchema = z.object({
  id: Uuid.nullable(),
  name: z.string(),
  paper: z.enum(BADGE_PAPER_SIZES),
  copies: z.number().int(),
  definition: BadgeDefinitionSchema,
  version: z.number().int().nullable(),
});
/** The template to print. */
export type PrintBadgeTemplate = z.infer<typeof PrintBadgeTemplateSchema>;
