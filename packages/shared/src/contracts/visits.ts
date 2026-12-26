/**
 * @file contracts/visits.ts
 * @module shared/contracts
 *
 * Demo-track API contract (docs/DEMO_PLAN.md §3): visitor types, hosts, visitors, photos,
 * visits (check-in / check-out / inside now), approvals, dashboard, reports and the audit log
 * viewer. The API validates requests with these schemas; the web app types its hooks with them.
 *
 * All routes are under `/api/v1`, require a Bearer token, and are tenant- and site-scoped on the
 * server. Errors use `ApiError` (contracts/errors.ts).
 */
import { z } from 'zod';
import { VISIT_STATUSES, VisitStatus } from '../enums.js';
import { FormDefinitionSchema, MobileSchema } from './forms.js';
import { ExpectedVisitSchema } from './invites.js';
import {
  VISITOR_IDENTIFIER_MAX_LENGTH,
  VisitorIdentifierInfoSchema,
} from './visitor-identifier.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/* ------------------------------------------------------------------ visitor types & forms -- */

/**
 * `GET /visitor-types` (guard+): active types with their published form.
 * `GET /admin/visitor-types` (config.manage): all types, including inactive ones.
 */
export const VisitorTypeSchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  /** Badge / chip colour, `#RRGGBB`. */
  color: z.string(),
  requiresApproval: z.boolean(),
  photoRequired: z.boolean(),
  /** Maximum visit length; after it the visit is flagged as overstay. */
  maxDurationMinutes: z.number().int(),
  /** False: no maximum stay; visits get no `expectedOutAt` and are never flagged as overstay. */
  maxStayEnabled: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  form: z.object({ versionId: Uuid, version: z.number().int(), definition: FormDefinitionSchema }),
});
/** A visitor type with its currently published form. */
export type VisitorType = z.infer<typeof VisitorTypeSchema>;

/** `POST /admin/visitor-types` and `PUT /admin/visitor-types/:id` body (settings only). */
export const VisitorTypeUpsertSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Use UPPER_CASE letters, digits and _'),
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  requiresApproval: z.boolean(),
  photoRequired: z.boolean(),
  maxDurationMinutes: z.number().int().min(15).max(1440),
  /** Maximum stay on/off; the minutes are kept while it is off. */
  maxStayEnabled: z.boolean().default(true),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(999),
});
/** Body for creating/updating a visitor type. */
export type VisitorTypeUpsert = z.infer<typeof VisitorTypeUpsertSchema>;

/**
 * `PUT /admin/visitor-types/:id/form` body. It publishes a NEW form version: published
 * versions are never edited, so old visits keep rendering with the form they were captured
 * with. Returns the updated `VisitorType`. Audited as `CONFIG.FORM_PUBLISHED`.
 */
export const PublishFormSchema = z.object({ definition: FormDefinitionSchema });

/* ---------------------------------------------------------------------------------- hosts -- */

/** `GET /employees?search=&limit=` (guard+): host picker. Matches name, code or department. */
export const EmployeeSummarySchema = z.object({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  department: z.string().nullable(),
  /** Masked for display, e.g. `98xxxxxx21`. The full number is only used by the "Call host" link. */
  phone: z.string().nullable(),
});
/** A host shown in the picker. */
export type EmployeeSummary = z.infer<typeof EmployeeSummarySchema>;

/* -------------------------------------------------------------------------------- visitors -- */

/**
 * `GET /visitors/lookup?mobile=` (visit.checkin): repeat-visitor auto-fill.
 * Returns `{ visitor: null }` for a first-time visitor, plus any invite waiting for the person
 * today (`invites`, ADR-056).
 *
 * The stored contact mobile is masked by the server for callers without `visitor.mobile_view`
 * (the guard by default, ADR-049, ADR-053): `mobileMasked` always, `mobile` only for holders. A
 * guard who keeps the stored number sends no `mobile` with `POST /visits`; the server takes it
 * from the visitor found by the identifier.
 */
export const VisitorLookupResponseSchema = z.object({
  visitor: z
    .object({
      id: Uuid,
      /** Always present (`98xxxxxx21`; '' for an anonymised visitor). */
      mobileMasked: z.string(),
      /** The full stored number, only for users with `visitor.mobile_view`. */
      mobile: z.string().optional(),
      /**
       * The configured identifier this visitor was matched on (ADR-024). For the MOBILE type the
       * display is masked too for users without `visitor.mobile_view`.
       */
      identifier: VisitorIdentifierInfoSchema,
      fullName: z.string(),
      /** Last photo; the guard can reuse it ("Use this photo") or retake. */
      photoFileId: Uuid.nullable(),
      visitCount: z.number().int(),
      lastVisitAt: IsoDateTime.nullable(),
      /** Last-used custom answers per visitor type code, for pre-filling the form. */
      lastCustomData: z.record(z.string(), z.record(z.string(), z.unknown())),
      lastVisitorTypeId: Uuid.nullable(),
      lastHost: z.object({ id: Uuid, name: z.string() }).nullable(),
    })
    .nullable(),
  /** Set when the mobile number is on the watchlist (ALERT shows a warning; BLOCK refuses entry). */
  watchlist: z.enum(['NONE', 'ALERT', 'BLOCK']),
  /**
   * Invites waiting for this person today at the device gate's site (ADR-056): people still
   * INVITED on an ACTIVE invite whose window overlaps today, matched on the typed mobile (MOBILE
   * identifier) or the found visitor's stored mobile. The same items as the guard's expected list
   * (`canArrive`, `arrivalOpensAt`/`ClosesAt`, `autoApprove`, mobile masked for the guard), so
   * the check-in can offer "Use invite". Empty when there is none (or no site / a BLOCK).
   */
  invites: z.array(ExpectedVisitSchema),
});
/** Repeat-visitor lookup result. */
export type VisitorLookupResponse = z.infer<typeof VisitorLookupResponseSchema>;

/**
 * `POST /files` (multipart, field `file`, query `kind=VISITOR_PHOTO`) → `{ id }`.
 * The API resizes to max 640 px JPEG and strips EXIF. Max 5 MB; images only.
 * `GET /files/:id` streams the image (auth + tenant check; the access is audited). The web app
 * fetches it as a blob with the Bearer token, since `<img src>` can't send headers.
 */
export const FileUploadResponseSchema = z.object({ id: Uuid });

/* ---------------------------------------------------------------------------------- visits -- */

/** `POST /visits` (visit.checkin): check-in. Header `x-gate-id` identifies the gate. */
export const CreateVisitSchema = z.object({
  visitorTypeId: Uuid,
  /**
   * Contact number (the host / emergency list needs one). Optional since ADR-053: leave it out to
   * keep the number the server already has, which a guard without `visitor.mobile_view` only sees
   * masked: the invite's number for an arrival (`inviteVisitId`), else the stored number of the
   * visitor found by `identifier` (tenants whose identifier is not MOBILE). Send it when the
   * guard typed a number (a new visitor, or "Change number"). With neither a body number nor a
   * stored one: 400 MOBILE_REQUIRED. With the MOBILE identifier it is also the identifier.
   */
  mobile: MobileSchema.optional(),
  /**
   * The configured visitor identifier as typed (ADR-024). Required unless the tenant's identifier
   * type is MOBILE, where `mobile` is the identifier. The API normalises it.
   */
  identifier: z.string().trim().min(1).max(VISITOR_IDENTIFIER_MAX_LENGTH).optional(),
  fullName: z.string().trim().min(2).max(100),
  photoFileId: Uuid.optional(),
  hostEmployeeId: Uuid,
  purpose: z.string().trim().min(1).max(200),
  /**
   * Optional: the PURPOSE lookup item the purpose was picked from (contracts/lookups.ts). Must be
   * an active item of the PURPOSE list (400 PURPOSE_NOT_FOUND); stored as `visits.purpose_item_id`.
   * `purpose` stays the text shown and searched.
   */
  purposeItemId: Uuid.optional(),
  /** Answers to the visitor type's published form; validated with `buildCustomDataSchema`. */
  customData: z.record(z.string(), z.unknown()),
  /** The form version shown to the guard; the API rejects a stale version (409 FORM_OUTDATED). */
  formVersionId: Uuid,
  /** Visitor accepted the consent text of that form version. */
  consent: z.literal(true),
  /**
   * Phase 2 (Step 8, ADR-038): the arrival of an invited person (`ExpectedVisit.visitId`). The
   * INVITED visit itself becomes the check-in (same validation, photo, watchlist and badge);
   * `visitorTypeId` and `hostEmployeeId` must equal the invite's (409 INVITE_MISMATCH), the
   * device must be at the invite's site, and now must be inside the arrival window (409
   * INVITE_NOT_ARRIVABLE). With `invite.autoApprove` the host's approval is skipped (not when the
   * watchlist raises an ALERT). 404 INVITE_VISITOR_NOT_FOUND, 409 INVITE_NOT_ACTIVE.
   */
  inviteVisitId: Uuid.optional(),
});
/** Check-in request body. */
export type CreateVisit = z.infer<typeof CreateVisitSchema>;

/**
 * Masks a phone number for display: first 2 and last 2 digits visible (`98xxxxxx21`). The one
 * masking scheme of the system: the API (`common/privacy/pii.ts` re-exports it) and
 * the web app (screens of users without `visitor.mobile_view`, the mock API) both use it.
 *
 * @param mobile - A phone number (any length), or null.
 * @returns The masked number; values of 4 characters or fewer are fully masked; null stays null.
 */
export function maskMobile(mobile: string | null | undefined): string | null {
  if (!mobile) return null;
  if (mobile.length <= 4) return 'x'.repeat(mobile.length);
  return `${mobile.slice(0, 2)}${'x'.repeat(mobile.length - 4)}${mobile.slice(-2)}`;
}

/** Values of `badge.mobileDisplay`: the visitor's mobile number on the pass (ADR-072). */
export const PASS_MOBILE_DISPLAYS = ['MASKED', 'FULL', 'HIDDEN'] as const;
/** How the pass shows the mobile number. */
export type PassMobileDisplay = (typeof PASS_MOBILE_DISPLAYS)[number];

/**
 * The mobile number as printed on the visitor pass.
 *
 * @param mobile  - The full number, or null/empty when there is none.
 * @param display - The `badge.mobileDisplay` setting.
 * @returns The text to print, or null for nothing.
 */
export function passMobileText(
  mobile: string | null | undefined,
  display: PassMobileDisplay,
): string | null {
  if (!mobile || display === 'HIDDEN') return null;
  return display === 'FULL' ? mobile : maskMobile(mobile);
}

/** A visit as shown in lists and on the badge. */
export const VisitSummarySchema = z.object({
  id: Uuid,
  status: z.enum(VISIT_STATUSES),
  badgeNo: z.string().nullable(),
  /** Opaque token printed as the QR code. Only returned to `visit.checkin` users. */
  qrToken: z.string().nullable(),
  visitor: z.object({
    id: Uuid,
    fullName: z.string(),
    /**
     * Always present (`98xxxxxx21`): the printed badge and the guard's offline copy only ever use
     * this one (ADR-049).
     */
    mobileMasked: z.string(),
    /**
     * The full number, only for users with `visitor.mobile_view` (every default role except
     * GUARD, ADR-049). Absent otherwise; screens show `mobile ?? mobileMasked`.
     */
    mobile: z.string().optional(),
    photoFileId: Uuid.nullable(),
  }),
  visitorType: z.object({ id: Uuid, code: z.string(), name: z.string(), color: z.string() }),
  host: z.object({ id: Uuid, name: z.string(), department: z.string().nullable() }),
  purpose: z.string(),
  gateIn: z.object({ id: Uuid, name: z.string() }).nullable(),
  gateOut: z.object({ id: Uuid, name: z.string() }).nullable(),
  createdAt: IsoDateTime,
  checkInAt: IsoDateTime.nullable(),
  checkOutAt: IsoDateTime.nullable(),
  expectedOutAt: IsoDateTime.nullable(),
  /** True when checked in and past `expectedOutAt`. */
  overstay: z.boolean(),
  /** Pending approval: when the host was asked, for the guard's countdown. */
  approvalRequestedAt: IsoDateTime.nullable(),
  /** Phase 2 (Step 8): the invite this visit came from, null for a walk-in. */
  inviteId: Uuid.nullable().optional(),
  /**
   * "Met host" (ADR-050): when the visit's host confirmed the meeting (`POST /visits/:id/met`);
   * null = not confirmed yet. ABSENT when `visit.hostConfirmsMeeting` is off at the visit's site:
   * screens then show no button, no status and no check-out warning.
   */
  hostMetAt: IsoDateTime.nullable().optional(),
});
/** A visit as shown in lists, on the badge and in the host's approval list. */
export type VisitSummary = z.infer<typeof VisitSummarySchema>;

/** `GET /visits/:id`: summary + the captured answers rendered with their own form version. */
export const VisitDetailSchema = VisitSummarySchema.extend({
  customData: z.record(z.string(), z.unknown()),
  formDefinition: FormDefinitionSchema,
  approvals: z.array(
    z.object({
      /**
       * Step outcome. Since Step 5 also SKIPPED (another approver of an any-of step answered, or
       * no approver could be resolved), TIMED_OUT (escalated to the next step) and CANCELLED
       * (guard override).
       */
      decision: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SKIPPED', 'TIMED_OUT', 'CANCELLED']),
      approverName: z.string().nullable(),
      decidedAt: IsoDateTime.nullable(),
      remarks: z.string().nullable(),
      /** Chain step (0-based); several rows share a step in an any-of step. Step 5+. */
      stepIndex: z.number().int().optional(),
      /** HOST | HOST_MANAGER | ROLE | USER. Step 5+. */
      approverType: z.string().optional(),
      /** When this step times out (null = no timer). Step 5+. */
      dueAt: IsoDateTime.nullable().optional(),
    }),
  ),
  /**
   * Check-out undo window (Step 6): until when `POST /visits/:id/checkout/undo` is accepted.
   * Null when the visit is not CHECKED_OUT or the window has passed / is switched off.
   */
  checkoutUndoUntil: IsoDateTime.nullable().optional(),
  overrideReason: z.string().nullable(),
  /**
   * The host's full, dialable phone for the guard's "Call host" button. Only filled for users
   * with `visit.checkin`; null otherwise or when the host has no phone.
   */
  hostPhone: z.string().nullable(),
  /**
   * The mobile number to print on the visitor pass (`badge.mobileDisplay` of the visit's site,
   * ADR-072); null = print none. Only for `visit.checkin` users while the visitor is inside:
   * absent otherwise, and the pass then uses `visitor.mobileMasked`.
   */
  passMobile: z.string().nullable().optional(),
});
/** Full visit detail. */
export type VisitDetail = z.infer<typeof VisitDetailSchema>;

/**
 * `POST /visits/checkout` (visit.checkout): by QR token (scan) or visit id (manual search).
 * Returns `VisitSummary`. 404 VISIT_NOT_FOUND for an unknown/used token, 409 INVALID_STATE if
 * the visit isn't checked in.
 */
export const CheckoutSchema = z.union([
  z.object({ qrToken: z.string().min(16).max(64), clientCheckedOutAt: IsoDateTime.optional() }),
  z.object({ visitId: Uuid, clientCheckedOutAt: IsoDateTime.optional() }),
]);
/**
 * Check-out request body. `clientCheckedOutAt` (Step 6, offline queue): when the guard really
 * checked the visitor out. The server uses it only if it is not before check-in, not more than
 * 2 minutes ahead of server time and not older than `visit.offlineCheckoutMaxHours`; otherwise it
 * uses its own clock. Both times are recorded in the audit meta.
 */
export type Checkout = z.infer<typeof CheckoutSchema>;

/**
 * `POST /visits/:id/checkout/undo` (visit.checkout): reverse a check-out made by mistake, within
 * `visit.checkoutUndoSeconds` of it (409 UNDO_WINDOW_PASSED after). The visit is CHECKED_IN again
 * with its old badge/QR; audited `VISIT.CHECKOUT_UNDONE` with the reason. Returns `VisitSummary`.
 */
export const UndoCheckoutSchema = z.object({ reason: z.string().trim().min(5).max(300) });
/** Undo check-out body. */
export type UndoCheckout = z.infer<typeof UndoCheckoutSchema>;

/**
 * `POST /visits/:id/met` (approval.decide; ADR-050), no body: the host confirms the visitor has
 * met them. Only the visit's own host (the employee linked to the caller's user), only while the
 * visit is CHECKED_IN, only with `visit.hostConfirmsMeeting` on at the visit's site. Idempotent:
 * a visit already marked answers 200 with the unchanged visit (no second audit row). Returns
 * `VisitSummary` with `hostMetAt`. Audited `VISIT.HOST_MET`; sends `visit.updated`.
 * Errors: 404 VISIT_NOT_FOUND, 403 NOT_YOUR_VISIT (anyone but the host, admins included),
 * 403 HOST_MEET_DISABLED (setting off), 409 INVALID_STATE (not inside).
 */
export const HostMetErrorCode = {
  NOT_YOUR_VISIT: 'NOT_YOUR_VISIT',
  HOST_MEET_DISABLED: 'HOST_MEET_DISABLED',
} as const;

/**
 * `POST /visits/:id/badge/pdf` (visit.checkin; ADR-064), no body, answers 204: permission to make a
 * PDF of the visitor pass, and the audit record of it (`VISIT.BADGE_PDF_CREATED`). The web app calls
 * it first and then draws the PDF itself. Only while the visit is CHECKED_IN and with
 * `badge.shareEnabled` on at the visit's site.
 * Errors: 404 VISIT_NOT_FOUND (also outside the user's sites), 403 BADGE_SHARE_DISABLED (setting
 * off), 409 INVALID_STATE (not inside).
 */
export const BadgeShareErrorCode = {
  BADGE_SHARE_DISABLED: 'BADGE_SHARE_DISABLED',
} as const;

/**
 * `POST /visits/:id/override` (visit.override): admit a PENDING_APPROVAL visit without the
 * host's answer. A reason is mandatory (audited `VISIT.OVERRIDDEN`). Returns `VisitSummary`.
 */
export const OverrideSchema = z.object({ reason: z.string().trim().min(5).max(300) });

/**
 * List endpoints, all returning `{ items: VisitSummary[] }`:
 * - `GET /visits/inside` (visit.view): currently CHECKED_IN at the user's sites (the evacuation list).
 * - `GET /visits?from=&to=&status=&q=` (visit.view): today's log / search; `q` matches name,
 *   mobile or badge number. Max 200 items, newest first. Visits of invited people that never
 *   reached the gate (INVITED, CANCELLED, NO_SHOW) are only listed when `status` asks for them
 *   (the guard's list for those is `GET /visits/expected`, contracts/invites.ts).
 * - `GET /visits/pending` (visit.view): PENDING_APPROVAL at the gate (guard countdown + "Call host").
 *
 * `GET /visits/mine` is paged instead, see {@link HostVisitPageSchema}.
 */
export const VisitListResponseSchema = z.object({ items: z.array(VisitSummarySchema) });
/** Visit list response. */
export type VisitListResponse = z.infer<typeof VisitListResponseSchema>;

/**
 * `GET /visits/mine?q=&status=&from=&to=&cursor=&limit=` (approval.decide): one page of ALL visits
 * the signed-in host ever received (no date limit unless asked, ADR-062), newest first. `q` matches
 * the visitor's name or mobile number; `from`/`to` are local dates, both included. `nextCursor` is the id of the last visit of
 * the page; send it back as `cursor` for the older ones. Null = no older visits.
 */
export const HostVisitPageSchema = z.object({
  items: z.array(VisitSummarySchema),
  nextCursor: Uuid.nullable(),
});
/** One page of the host's own visits. */
export type HostVisitPage = z.infer<typeof HostVisitPageSchema>;

/** Query of `GET /visits/mine`. Keep the filters the same while paging. */
export const HostVisitQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(VISIT_STATUSES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  cursor: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
/** Filters and paging of the host's own visits. */
export type HostVisitQuery = z.infer<typeof HostVisitQuerySchema>;

/** Query of `GET /visits`. */
export const VisitSearchQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  status: z.enum(VISIT_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
});

/* ------------------------------------------------------------------------------- approvals -- */

/**
 * `GET /approvals/mine` (approval.decide): PENDING_APPROVAL visits where the logged-in host is
 * the host, as `{ items: VisitSummary[] }`. The web app polls it every few seconds to ring.
 * `POST /approvals/:visitId/decision` body below → `VisitSummary`. Audited `APPROVAL.APPROVED` /
 * `APPROVAL.REJECTED`. 409 INVALID_STATE if already decided.
 */
export const ApprovalDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  remarks: z.string().trim().max(300).optional(),
});
/** Host decision body. */
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/* --------------------------------------------------------------------- dashboard & reports -- */

/** `GET /dashboard/today` (visit.view): live counters for the admin dashboard. */
export const DashboardTodaySchema = z.object({
  checkedInToday: z.number().int(),
  checkedOutToday: z.number().int(),
  insideNow: z.number().int(),
  pendingApproval: z.number().int(),
  overstay: z.number().int(),
  /** Last 7 days including today, oldest first. */
  last7Days: z.array(z.object({ date: z.iso.date(), visits: z.number().int() })),
});
/** Dashboard counters. */
export type DashboardToday = z.infer<typeof DashboardTodaySchema>;

/**
 * `GET /reports/summary?from=&to=` (report.view).
 * `GET /reports/export?from=&to=&format=xlsx` (report.export) streams an Excel visitor register
 * (audited `DATA_ACCESS.REPORT_EXPORTED` with filters + row count; mobile numbers in full with
 * `visitor.mobile_view`, masked otherwise, ADR-049).
 */
export const ReportSummarySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  totalVisits: z.number().int(),
  uniqueVisitors: z.number().int(),
  avgDurationMinutes: z.number().nullable(),
  byType: z.array(
    z.object({ code: z.string(), name: z.string(), color: z.string(), visits: z.number().int() }),
  ),
  byDay: z.array(z.object({ date: z.iso.date(), visits: z.number().int() })),
  byHour: z.array(z.object({ hour: z.number().int().min(0).max(23), visits: z.number().int() })),
  /** `id` = employee id, so a click on a host filters the register. */
  topHosts: z.array(z.object({ id: Uuid, name: z.string(), visits: z.number().int() })),
});
/** Report summary. */
export type ReportSummary = z.infer<typeof ReportSummarySchema>;

/** Visit states a report row can have: reports list admitted visits (check-in in the range). */
export const REPORT_STATUSES = [VisitStatus.CHECKED_IN, VisitStatus.CHECKED_OUT] as const;

/**
 * Query of the report endpoints. Defaults: the last 30 days. Max range 366 days. The summary, the
 * register and the Excel export take the same filters, so all three always show the same visits.
 */
export const ReportQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  /**
   * Part of the visitor's name or badge number, or the mobile. Callers without
   * `visitor.mobile_view` match a mobile only by the complete number, so searching digit by digit
   * cannot reveal a masked one. Never written to the audit trail (personal data).
   */
  q: z.string().trim().max(100).optional(),
  siteId: Uuid.optional(),
  visitorTypeCode: z.string().max(40).optional(),
  hostEmployeeId: Uuid.optional(),
  /** Exact department name of the host. */
  department: z.string().trim().max(100).optional(),
  status: z.enum(REPORT_STATUSES).optional(),
});
/** Filters shared by the report endpoints. */
export type ReportQuery = z.infer<typeof ReportQuerySchema>;

/** Rows per page of the on-screen register. */
export const REPORT_PAGE_SIZE_MAX = 100;

/** Query of `GET /reports/register`: the report filters plus the page. */
export const ReportRegisterQuerySchema = ReportQuerySchema.extend({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(REPORT_PAGE_SIZE_MAX).default(25),
});
/** Query of the on-screen register. */
export type ReportRegisterQuery = z.infer<typeof ReportRegisterQuerySchema>;

/** One line of the visitor register: the same facts as a row of the Excel export. */
export const ReportRegisterRowSchema = z.object({
  /** Visit id (opens the visit details). */
  id: Uuid,
  badgeNo: z.string().nullable(),
  checkInAt: IsoDateTime,
  checkOutAt: IsoDateTime.nullable(),
  /** Whole minutes on site; null while the visitor is still inside. */
  minutes: z.number().int().nullable(),
  visitorName: z.string(),
  /** Full with `visitor.mobile_view`, masked otherwise (ADR-053). */
  mobile: z.string().nullable(),
  typeName: z.string(),
  typeColor: z.string(),
  hostName: z.string(),
  department: z.string().nullable(),
  purpose: z.string(),
  status: z.enum(VISIT_STATUSES),
  siteName: z.string(),
  gateIn: z.string().nullable(),
  gateOut: z.string().nullable(),
  /** When the host confirmed the meeting (ADR-050). */
  hostMetAt: IsoDateTime.nullable(),
});
/** One line of the visitor register. */
export type ReportRegisterRow = z.infer<typeof ReportRegisterRowSchema>;

/**
 * `GET /reports/register` (report.view): one page of the visitor register, newest check-in first.
 * Audited as `DATA_ACCESS.REPORT_VIEWED` (range, filter names and total; never the search text).
 */
export const ReportRegisterPageSchema = z.object({
  /** IANA timezone the report's days and times are shown in. */
  timezone: z.string(),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  items: z.array(ReportRegisterRowSchema),
});
/** One page of the visitor register. */
export type ReportRegisterPage = z.infer<typeof ReportRegisterPageSchema>;

/** `GET /reports/filter-options` (report.view): choices of the filter lists, own sites only. */
export const ReportFilterOptionsSchema = z.object({
  sites: z.array(z.object({ id: Uuid, name: z.string() })),
  types: z.array(z.object({ code: z.string(), name: z.string(), color: z.string() })),
  departments: z.array(z.string()),
});
/** Choices of the report filters. */
export type ReportFilterOptions = z.infer<typeof ReportFilterOptionsSchema>;

/** Query of `GET /reports/hosts`: a name part, or the id of an already chosen host. */
export const ReportHostQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  id: Uuid.optional(),
});
/** `GET /reports/hosts` (report.view): up to 20 matching hosts, inactive ones included. */
export const ReportHostsSchema = z.object({
  items: z.array(z.object({ id: Uuid, name: z.string(), department: z.string().nullable() })),
});
/** Hosts offered by the report filter. */
export type ReportHosts = z.infer<typeof ReportHostsSchema>;

/* ------------------------------------------------------------------------------- audit log -- */

/** One audit record as shown in the viewer (never contains personal data values). */
export const AuditLogItemSchema = z.object({
  id: z.string(),
  seq: z.string(),
  at: IsoDateTime,
  actorType: z.string(),
  actorName: z.string().nullable(),
  actorRole: z.string().nullable(),
  category: z.string(),
  action: z.string(),
  entity: z.string().nullable(),
  entityId: z.string().nullable(),
  entityLabel: z.string().nullable(),
  outcome: z.string(),
  reason: z.string().nullable(),
  ip: z.string().nullable(),
  gateName: z.string().nullable(),
  changes: z.unknown().nullable(),
});
/** An audit record in the viewer. */
export type AuditLogItem = z.infer<typeof AuditLogItemSchema>;

/**
 * `GET /audit/logs?from=&to=&category=&action=&q=&cursor=&limit=` (audit.view), newest first,
 * `limit` ≤ 100. `GET /audit/entity/:entity/:id` returns the full timeline of one entity (e.g. a
 * visit) oldest first as `{ items, nextCursor: null }`. Viewing is itself audited
 * (`DATA_ACCESS.AUDIT_TRAIL_VIEWED`).
 */
export const AuditLogPageSchema = z.object({
  items: z.array(AuditLogItemSchema),
  nextCursor: z.string().nullable(),
});
/** One page of the audit log. */
export type AuditLogPage = z.infer<typeof AuditLogPageSchema>;

/** Query of `GET /audit/logs`. */
export const AuditLogQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  category: z.string().max(40).optional(),
  action: z.string().max(80).optional(),
  q: z.string().trim().max(100).optional(),
  /** Only records made by this user (user-activity view, Step 7). */
  actorId: Uuid.optional(),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
