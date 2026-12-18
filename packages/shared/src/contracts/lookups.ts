/**
 * @file contracts/lookups.ts
 * @module shared/contracts
 *
 * Lookup lists (SYSTEM_DESIGN §5.4: departments, purposes, ID types, vehicle types, materials).
 * Admin routes (config.manage; audited + config_history; bump config version → SSE):
 *   GET  /admin/lookups                          lists with item counts
 *   GET  /admin/lookups/:id                      one list with all items (inactive too)
 *   POST /admin/lookups                          create list           CONFIG.LOOKUP_LIST_CREATED
 *   PUT  /admin/lookups/:id                      name/description/active  CONFIG.LOOKUP_LIST_UPDATED
 *   POST /admin/lookups/:id/items                add item              CONFIG.LOOKUP_ITEM_CREATED
 *   PUT  /admin/lookups/:id/items/:itemId        label/order/active/meta  CONFIG.LOOKUP_ITEM_UPDATED
 * Codes are fixed after creation (answers and reports store them). There is no delete:
 * deactivate instead. System lists (DEPARTMENT, PURPOSE, ID_TYPE) cannot be deactivated.
 * Every screen gets the ACTIVE lists/items in `GET /config/snapshot` (`lookups`).
 * `POST /visits` accepts an optional `purposeItemId` (an active PURPOSE item).
 */
import { z } from 'zod';
import { LOOKUP_ITEM_CODE_PATTERN, LOOKUP_LIST_CODE_PATTERN } from '../config/codes.js';

const Uuid = z.uuid();

/** Error codes. */
export const LookupErrorCode = {
  LOOKUP_NOT_FOUND: 'LOOKUP_NOT_FOUND',
  LOOKUP_ITEM_NOT_FOUND: 'LOOKUP_ITEM_NOT_FOUND',
  /** 409 */
  LOOKUP_CODE_TAKEN: 'LOOKUP_CODE_TAKEN',
  /** 409 */
  LOOKUP_ITEM_CODE_TAKEN: 'LOOKUP_ITEM_CODE_TAKEN',
  /** 409: a system list cannot be deactivated. */
  LOOKUP_IS_SYSTEM: 'LOOKUP_IS_SYSTEM',
  /** 409: nothing changed. */
  LOOKUP_UNCHANGED: 'LOOKUP_UNCHANGED',
  /** 400 (POST /visits): purposeItemId is not an active PURPOSE item. */
  PURPOSE_NOT_FOUND: 'PURPOSE_NOT_FOUND',
} as const;

/** Item `meta`: a small object of display hints (`color`, an ID type's `pattern`). */
const MetaSchema = z
  .record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()]))
  .refine((m) => Object.keys(m).length <= 20, 'At most 20 entries');

/** One item. */
export const LookupItemSchema = z.object({
  id: Uuid,
  code: z.string(),
  label: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  meta: z.record(z.string(), z.unknown()),
});
/** A lookup item. */
export type LookupItem = z.infer<typeof LookupItemSchema>;

/** A list (with items in the detail route; `itemCount` in the list route). */
export const LookupListSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  isActive: z.boolean(),
  itemCount: z.number().int(),
  items: z.array(LookupItemSchema).optional(),
});
/** A lookup list. */
export type LookupList = z.infer<typeof LookupListSchema>;

/** `GET /admin/lookups` response. */
export const LookupListPageSchema = z.object({ items: z.array(LookupListSchema) });

/** `POST /admin/lookups` body. */
export const CreateLookupListSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(LOOKUP_LIST_CODE_PATTERN, 'Use UPPER_CASE letters, digits and _'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).nullable().default(null),
});
/** Create-list body. */
export type CreateLookupList = z.infer<typeof CreateLookupListSchema>;

/** `PUT /admin/lookups/:id` body (code fixed). */
export const UpdateLookupListSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).nullable(),
  isActive: z.boolean(),
});
/** Update-list body. */
export type UpdateLookupList = z.infer<typeof UpdateLookupListSchema>;

/** `POST /admin/lookups/:id/items` body. */
export const CreateLookupItemSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(LOOKUP_ITEM_CODE_PATTERN, 'Use UPPER_CASE letters, digits and _'),
  label: z.string().trim().min(1).max(120),
  sortOrder: z.number().int().min(0).max(100000).default(0),
  meta: MetaSchema.default({}),
});
/** Create-item body. */
export type CreateLookupItem = z.infer<typeof CreateLookupItemSchema>;

/** `PUT /admin/lookups/:id/items/:itemId` body (code fixed). */
export const UpdateLookupItemSchema = z.object({
  label: z.string().trim().min(1).max(120),
  sortOrder: z.number().int().min(0).max(100000),
  isActive: z.boolean(),
  meta: MetaSchema,
});
/** Update-item body. */
export type UpdateLookupItem = z.infer<typeof UpdateLookupItemSchema>;
