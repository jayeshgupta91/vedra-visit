/**
 * @file contracts/security.ts
 * @module shared/contracts
 *
 * Security supervisor and auditor features (ADR-026):
 *
 *   Watchlist (permission `watchlist.manage`): people to warn about (ALERT) or refuse (BLOCK)
 *     GET  /watchlist?search=&action=&active=   → WatchlistListResponse
 *     POST /watchlist                            CreateWatchlistEntry → WatchlistEntry
 *     PUT  /watchlist/:id                        UpdateWatchlistEntry → WatchlistEntry
 *     POST /watchlist/:id/status                 SetWatchlistStatus   → WatchlistEntry
 *   The gate check (lookup + check-in) already matches active entries on mobile and ID hash;
 *   these endpoints only manage the entries. Matching identifiers (mobile, ID number) are
 *   fixed after creation: to change them, deactivate and add a new entry.
 *
 *   Visit edit (permission `visit.edit`): correct a visit or extend a stay, with a reason
 *     PATCH /visits/:id                          EditVisit → VisitDetail
 *
 *   Audit export (permission `audit.export`)
 *     GET  /audit/export?from&to&category&action&q&format=csv|xlsx   → file download
 *
 * Privacy (CLAUDE.md rule 5): ID numbers are stored only as HMAC + masked last 4 (the same
 * scheme as visits). Audit `changes` hold field names and non-personal values (action, isActive),
 * never names, mobiles or ID numbers. Error codes: WATCHLIST_IDENTIFIER_REQUIRED,
 * WATCHLIST_DUPLICATE (an active entry with the same mobile or ID exists), WATCHLIST_NOT_FOUND,
 * INVALID_STATE (visit not editable), INVALID_EXPECTED_OUT, EXPORT_TOO_LARGE, INVALID_RANGE.
 */
import { z } from 'zod';
import { MobileSchema } from './forms.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** What happens when a visitor matches: warn the guard, or refuse entry. */
export const WATCHLIST_ACTION_TYPES = ['ALERT', 'BLOCK'] as const;
/** Watchlist action. */
export type WatchlistActionType = (typeof WATCHLIST_ACTION_TYPES)[number];

/** A watchlist entry as shown to the security supervisor. */
export const WatchlistEntrySchema = z.object({
  id: Uuid,
  name: z.string(),
  /** Full mobile: the supervisor needs it to recognise the person. */
  mobile: z.string().nullable(),
  /** Masked ID number (last 4), never the full number. */
  idNumberMasked: z.string().nullable(),
  action: z.enum(WATCHLIST_ACTION_TYPES),
  reason: z.string(),
  isActive: z.boolean(),
  createdBy: z.object({ id: Uuid, name: z.string() }).nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
/** Watchlist entry. */
export type WatchlistEntry = z.infer<typeof WatchlistEntrySchema>;

/** `GET /watchlist` response. */
export const WatchlistListResponseSchema = z.object({ items: z.array(WatchlistEntrySchema) });
/** Watchlist list. */
export type WatchlistListResponse = z.infer<typeof WatchlistListResponseSchema>;

/** `GET /watchlist` query (search matches name or mobile). */
export const WatchlistQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  action: z.enum(WATCHLIST_ACTION_TYPES).optional(),
  active: z.enum(['true', 'false']).optional(),
});
/** Watchlist query. */
export type WatchlistQuery = z.infer<typeof WatchlistQuerySchema>;

/** `POST /watchlist`. At least one of mobile / idNumber (400 WATCHLIST_IDENTIFIER_REQUIRED). */
export const CreateWatchlistEntrySchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    mobile: MobileSchema.optional(),
    /** Any government ID; normalised (upper-case, no spaces/dashes) and stored as HMAC + masked. */
    idNumber: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{4,20}$/, 'Use 4–20 letters or digits'))
      .optional(),
    action: z.enum(WATCHLIST_ACTION_TYPES),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((v) => v.mobile !== undefined || v.idNumber !== undefined, {
    path: ['mobile'],
    message: 'Give a mobile number or an ID number',
  });
/** Create watchlist entry body. */
export type CreateWatchlistEntry = z.infer<typeof CreateWatchlistEntrySchema>;

/** `PUT /watchlist/:id`: name, action and reason (identifiers are fixed). */
export const UpdateWatchlistEntrySchema = z.object({
  name: z.string().trim().min(2).max(100),
  action: z.enum(WATCHLIST_ACTION_TYPES),
  reason: z.string().trim().min(3).max(300),
});
/** Update watchlist entry body. */
export type UpdateWatchlistEntry = z.infer<typeof UpdateWatchlistEntrySchema>;

/** `POST /watchlist/:id/status`. Removing someone from the list needs a reason (audited). */
export const SetWatchlistStatusSchema = z.object({
  isActive: z.boolean(),
  reason: z.string().trim().min(3).max(300),
});
/** Watchlist status body. */
export type SetWatchlistStatus = z.infer<typeof SetWatchlistStatusSchema>;

/**
 * `PATCH /visits/:id` (visit.edit). Editable while PENDING_APPROVAL or CHECKED_IN
 * (409 INVALID_STATE otherwise). Send only what changes, plus the mandatory reason.
 * - `customData` is validated against the visit's own form version.
 * - `expectedOutAt` (extend or shorten a stay) must be after check-in (400 INVALID_EXPECTED_OUT);
 *   only for CHECKED_IN visits.
 * The host cannot be changed here (approval routing): reject and check in again instead.
 */
export const EditVisitSchema = z
  .object({
    purpose: z.string().trim().min(1).max(200).optional(),
    customData: z.record(z.string(), z.unknown()).optional(),
    expectedOutAt: IsoDateTime.optional(),
    reason: z.string().trim().min(3).max(300),
  })
  .refine(
    (v) => v.purpose !== undefined || v.customData !== undefined || v.expectedOutAt !== undefined,
    { message: 'Nothing to change' },
  );
/** Edit visit body. */
export type EditVisit = z.infer<typeof EditVisitSchema>;

/** Export formats. */
export const AUDIT_EXPORT_FORMATS = ['csv', 'xlsx'] as const;

/**
 * `GET /audit/export` query. Same filters as the audit viewer; at most 366 days
 * (400 INVALID_RANGE) and 100 000 rows (413 EXPORT_TOO_LARGE). Rows include seq, time, actor,
 * role, IP, category, action, entity, label, reason, changes/meta JSON, prev_hash and hash, so an
 * external auditor can re-verify the chain. The export itself is audited
 * (`DATA_ACCESS.AUDIT_EXPORTED`, meta = filters + row count).
 */
export const AuditExportQuerySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  category: z.string().max(40).optional(),
  action: z.string().max(80).optional(),
  q: z.string().trim().max(100).optional(),
  /** Only records made by this user (Step 7). */
  actorId: z.uuid().optional(),
  format: z.enum(AUDIT_EXPORT_FORMATS).default('xlsx'),
});
/** Audit export query. */
export type AuditExportQuery = z.infer<typeof AuditExportQuerySchema>;
