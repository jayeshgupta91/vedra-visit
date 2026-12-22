/**
 * @file contracts/invites.ts
 * @module shared/contracts
 *
 * Pre-registration / invites (ROADMAP Phase 2 Step 8, ADR-038). A host (or an admin) says
 * "these people are coming tomorrow between 10:00 and 12:00": the API stores one invite and ONE
 * `INVITED` visit per person (`visits.invite_id`), so the arrival at the gate turns that same
 * visit row into a normal check-in (same form, flow, photo, watchlist and badge logic).
 *
 * Nothing is sent to the visitor (no e-mail/SMS/link in this step): the guard sees the expected
 * people at the gate and admits them quickly; with `invite.autoApprove` (default on) the host's
 * approval is skipped and the host is only notified that the visitor arrived.
 *
 * Routes (all `/api/v1`, Bearer token):
 *   POST /invites                                   invite.create  CreateInvite → Invite (201)
 *   GET  /invites/mine?from=&to=&status=            invite.create  → { items: Invite[] } (host = me or created by me)
 *   GET  /invites/mine/day-pdf?date=                invite.create  → application/pdf: who is coming on one day
 *                                                                    (the caller's invites; ADR-055, to share it)
 *   GET  /invites?from=&to=&siteId=&status=&q=      invite.manage  → { items: Invite[] } (whole tenant)
 *   GET  /invites/:id                               invite.create (own) | invite.manage → Invite
 *   PUT  /invites/:id                               invite.create (own) | invite.manage  UpdateInvite → Invite
 *   POST /invites/:id/cancel                        invite.create (own) | invite.manage  CancelInvite → Invite
 *   POST /invites/:id/visitors/:visitId/cancel      invite.create (own) | invite.manage  CancelInvite → Invite
 *
 *   GET  /visits/expected?siteId=&date=&q=          visit.checkin  → ExpectedVisitList (guard's "Expected today")
 *   POST /visits  { …CreateVisit, inviteVisitId }   visit.checkin  arrival = the normal check-in of the invited visit
 *
 * Errors: `InviteErrorCode` below plus the usual VALIDATION_FAILED / FORBIDDEN. Audit actions:
 * `INVITE.CREATED|UPDATED|CANCELLED|VISITOR_CANCELLED|COMPLETED|EXPIRED`, `VISIT.MARKED_NO_SHOW`,
 * `DATA_ACCESS.INVITE_LIST_EXPORTED` (the day PDF; counts only) (enums.ts); the arrival writes the normal `VISIT.*` records with `meta.inviteId` (and
 * `APPROVAL.AUTO_APPROVED` with `meta.rule = 'invite.autoApprove'` when the approval is skipped).
 * SSE: `invite.updated { inviteId, siteId }` (ids only) after every invite change, plus the
 * usual `visit.updated` for each visit that changes.
 */
import { z } from 'zod';
import { MobileSchema } from './forms.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/* ---------------------------------------------------------------------------- code lists -- */

/**
 * Status of an invite as a whole (derived from its visits, stored for lists and the job):
 *   ACTIVE     at least one invited person can still arrive
 *   COMPLETED  nobody is left to arrive and at least one person arrived
 *   EXPIRED    nobody arrived and the arrival window (+ late grace) has passed
 *   CANCELLED  the host cancelled the invite (or every person on it)
 */
export const INVITE_STATUSES = ['ACTIVE', 'COMPLETED', 'EXPIRED', 'CANCELLED'] as const;
/** An invite status. See {@link INVITE_STATUSES}. */
export type InviteStatus = (typeof INVITE_STATUSES)[number];

/**
 * What happened to one invited person (derived from the visit status):
 *   INVITED    expected, not yet at the gate (visit status INVITED)
 *   ARRIVED    came to the gate: waiting for approval, inside, left, rejected or blocked
 *              (the exact `visitStatus` is in the item)
 *   CANCELLED  taken off the invite by the host (visit status CANCELLED)
 *   NO_SHOW    did not come within the window + late grace (visit status NO_SHOW)
 */
export const INVITE_VISITOR_STATES = ['INVITED', 'ARRIVED', 'CANCELLED', 'NO_SHOW'] as const;
/** A per-person invite state. See {@link INVITE_VISITOR_STATES}. */
export type InviteVisitorState = (typeof INVITE_VISITOR_STATES)[number];

/**
 * Where "now" is relative to an invited person's arrival window:
 *   TOO_EARLY  before `expectedFrom − invite.arrivalEarlyMinutes`: the invite cannot be used yet
 *   EARLY      inside the early grace, before `expectedFrom`
 *   ON_TIME    between `expectedFrom` and `expectedTo`
 *   LATE       after `expectedTo`, inside `invite.arrivalLateMinutes`
 *   MISSED     after the late grace: the no-show job closes the visit
 * The guard may use the invite (arrival) in EARLY, ON_TIME and LATE only.
 */
export const ARRIVAL_WINDOW_STATES = ['TOO_EARLY', 'EARLY', 'ON_TIME', 'LATE', 'MISSED'] as const;
/** An arrival window state. See {@link ARRIVAL_WINDOW_STATES}. */
export type ArrivalWindowState = (typeof ARRIVAL_WINDOW_STATES)[number];

/** Error codes of the invite routes and of the invite arrival on `POST /visits`. */
export const InviteErrorCode = {
  /** 404: unknown invite, another tenant's, or not the caller's (without invite.manage). */
  INVITE_NOT_FOUND: 'INVITE_NOT_FOUND',
  /** 404: the visit is not a person of this invite. */
  INVITE_VISITOR_NOT_FOUND: 'INVITE_VISITOR_NOT_FOUND',
  /** 403: `invite.enabled` is off for this site. */
  INVITES_DISABLED: 'INVITES_DISABLED',
  /** 400: `expectedFrom` is in the past, `expectedTo` is not after it, or the window is longer than {@link INVITE_MAX_WINDOW_DAYS} days. */
  INVITE_WINDOW_INVALID: 'INVITE_WINDOW_INVALID',
  /** 400: `expectedFrom` is more than `invite.maxDaysAhead` days ahead (`details.maxDaysAhead`). */
  INVITE_TOO_FAR_AHEAD: 'INVITE_TOO_FAR_AHEAD',
  /** 400: more people than `invite.maxVisitorsPerInvite` (`details.max`). */
  INVITE_TOO_MANY_VISITORS: 'INVITE_TOO_MANY_VISITORS',
  /** 400: the caller has no employee record and none was chosen (`hostEmployeeId`). */
  INVITE_HOST_REQUIRED: 'INVITE_HOST_REQUIRED',
  /** 404: the chosen host is not an active employee. */
  INVITE_HOST_NOT_FOUND: 'INVITE_HOST_NOT_FOUND',
  /** 404: the site is unknown, inactive or not one of the caller's sites. */
  INVITE_SITE_NOT_FOUND: 'INVITE_SITE_NOT_FOUND',
  /** 404: the gate is unknown, inactive or not at the invite's site. */
  INVITE_GATE_NOT_FOUND: 'INVITE_GATE_NOT_FOUND',
  /** 404: the visitor type is unknown or inactive. */
  INVITE_VISITOR_TYPE_NOT_FOUND: 'INVITE_VISITOR_TYPE_NOT_FOUND',
  /** 409: the invite (or this person) is no longer ACTIVE / INVITED. */
  INVITE_NOT_ACTIVE: 'INVITE_NOT_ACTIVE',
  /**
   * 409 (`POST /visits` with `inviteVisitId`): outside the arrival window. `details.state` is an
   * {@link ArrivalWindowState}, `details.opensAt` / `details.closesAt` ISO times. The guard can
   * still check the visitor in as a walk-in.
   */
  INVITE_NOT_ARRIVABLE: 'INVITE_NOT_ARRIVABLE',
  /**
   * 409 (`POST /visits` with `inviteVisitId`): the check-in names another host or visitor type
   * than the invite (`details.field` = `hostEmployeeId` | `visitorTypeId`), or another site.
   */
  INVITE_MISMATCH: 'INVITE_MISMATCH',
  /** 403 (`GET /invites/mine/day-pdf`): `invite.shareDayList` is off for the organisation. */
  INVITE_SHARE_DISABLED: 'INVITE_SHARE_DISABLED',
  /**
   * 404 (`GET /invites/mine/day-pdf`): nobody is on the host's invites that day (removed people
   * and cancelled invites do not count), so no empty PDF is made.
   */
  INVITE_DAY_EMPTY: 'INVITE_DAY_EMPTY',
} as const;
/** An invite error code. */
export type InviteErrorCode = (typeof InviteErrorCode)[keyof typeof InviteErrorCode];

/** Longest arrival window of one invite (a guardrail, not a setting: longer stays are Step 10 passes). */
export const INVITE_MAX_WINDOW_DAYS = 7;
/** Tolerated client clock lag for `expectedFrom` "now" (a form opened a few minutes ago). */
export const INVITE_PAST_SKEW_MINUTES = 15;
/**
 * "Any time that day" (ADR-057): an invite without a fixed time is stored as the whole site-local
 * day, from 00:00 to 23:59. No extra column: screens and the PDF recognise the window by these
 * two times ({@link isAllDayWindow}).
 */
export const INVITE_ALL_DAY_FROM = '00:00';
/** End time of an "any time that day" window (see {@link INVITE_ALL_DAY_FROM}). */
export const INVITE_ALL_DAY_TO = '23:59';
/** Hard upper bound of people per invite; `invite.maxVisitorsPerInvite` may only lower it. */
export const INVITE_MAX_VISITORS = 20;

/* ------------------------------------------------------------------------------ requests -- */

/** One person on an invite, as the host types them. */
export const InviteVisitorInputSchema = z.object({
  /** Full name as the host knows it; the guard can correct it at arrival. */
  name: z.string().trim().min(2).max(100),
  /** 10-digit Indian mobile, validated exactly like the check-in (`MobileSchema`). */
  mobile: MobileSchema,
  company: z.string().trim().max(100).optional(),
  email: z.email().trim().toLowerCase().max(200).optional(),
});
/** One invited person (request). */
export type InviteVisitorInput = z.infer<typeof InviteVisitorInputSchema>;

/** Fields shared by create and update: window, purpose, note, optional gate. */
const InviteWindowFields = {
  /** Start of the expected arrival window (ISO with offset). */
  expectedFrom: IsoDateTime,
  /** End of the window; must be after `expectedFrom`, at most {@link INVITE_MAX_WINDOW_DAYS} days later. */
  expectedTo: IsoDateTime,
  /** Shown to the guard and stored on each visit (same rules as the check-in purpose). */
  purpose: z.string().trim().min(1).max(200),
  /** Optional PURPOSE lookup item the purpose was picked from (400 PURPOSE_NOT_FOUND). */
  purposeItemId: Uuid.optional(),
  /** Note for the guard ("meeting room 3, bring laptop pass"). Shown on the expected list. */
  note: z.string().trim().max(500).optional(),
  /** Gate the visitors will use (optional; the expected list is per site). */
  gateId: Uuid.optional(),
};

/** `expectedTo > expectedFrom` and the window is at most {@link INVITE_MAX_WINDOW_DAYS} days. */
function checkWindow(v: { expectedFrom: string; expectedTo: string }, ctx: z.RefinementCtx): void {
  const from = Date.parse(v.expectedFrom);
  const to = Date.parse(v.expectedTo);
  if (!(to > from)) {
    ctx.addIssue({
      code: 'custom',
      path: ['expectedTo'],
      message: 'The end must be after the start',
    });
  } else if (to - from > INVITE_MAX_WINDOW_DAYS * 86_400_000) {
    ctx.addIssue({
      code: 'custom',
      path: ['expectedTo'],
      message: `The window can be at most ${INVITE_MAX_WINDOW_DAYS} days`,
    });
  }
}

/**
 * `POST /invites` body. The server also checks: `expectedFrom` not more than
 * {@link INVITE_PAST_SKEW_MINUTES} minutes in the past (400 INVITE_WINDOW_INVALID; not checked for
 * an "any time that day" window, whose start is today's 00:00, ADR-057) and not more
 * than `invite.maxDaysAhead` days ahead (400 INVITE_TOO_FAR_AHEAD); at most
 * `invite.maxVisitorsPerInvite` people (400 INVITE_TOO_MANY_VISITORS); `invite.enabled` at the
 * site (403 INVITES_DISABLED).
 */
export const CreateInviteSchema = z
  .object({
    siteId: Uuid,
    visitorTypeId: Uuid,
    /**
     * The host. Without `invite.manage` it must be omitted or equal the caller's own employee
     * (403 FORBIDDEN otherwise); with `invite.manage` any active employee. Default: the caller's
     * employee (400 INVITE_HOST_REQUIRED when the caller has none).
     */
    hostEmployeeId: Uuid.optional(),
    ...InviteWindowFields,
    visitors: z.array(InviteVisitorInputSchema).min(1).max(INVITE_MAX_VISITORS),
  })
  .superRefine((v, ctx) => {
    checkWindow(v, ctx);
    // The same person twice on one invite would create two expected visits for one arrival.
    const seen = new Set<string>();
    v.visitors.forEach((p, i) => {
      if (seen.has(p.mobile)) {
        ctx.addIssue({
          code: 'custom',
          path: ['visitors', i, 'mobile'],
          message: 'This mobile number is already on the invite',
        });
      }
      seen.add(p.mobile);
    });
  });
/** Create-invite body. */
export type CreateInvite = z.infer<typeof CreateInviteSchema>;

/**
 * `PUT /invites/:id` body: the new window, purpose, note and gate (full replacement of these
 * fields; omitted optional fields are cleared). Only while the invite is ACTIVE (409
 * INVITE_NOT_ACTIVE). The same window checks as create; people still INVITED move with it.
 * No-op (no audit) when nothing changed.
 */
export const UpdateInviteSchema = z.object(InviteWindowFields).superRefine(checkWindow);
/** Update-invite body. */
export type UpdateInvite = z.infer<typeof UpdateInviteSchema>;

/** `POST /invites/:id/cancel` and `POST /invites/:id/visitors/:visitId/cancel` body. */
export const CancelInviteSchema = z.object({
  /** Optional, kept on the invite (not in the audit `changes`: free text). */
  reason: z.string().trim().max(300).optional(),
});
/** Cancel body. */
export type CancelInvite = z.infer<typeof CancelInviteSchema>;

/** Query of `GET /invites/mine` and `GET /invites` (dates are site-local, window overlap). */
export const InviteListQuerySchema = z.object({
  /** First day (inclusive). Default: today. */
  from: z.iso.date().optional(),
  /** Last day (inclusive). Default: `from` + 30 days. At most 92 days after `from`. */
  to: z.iso.date().optional(),
  status: z.enum(INVITE_STATUSES).optional(),
  /** `GET /invites` only: one site. */
  siteId: Uuid.optional(),
  /** `GET /invites` only: person name, mobile or company, or the host's name. */
  q: z.string().trim().max(100).optional(),
});
/** Invite list query. */
export type InviteListQuery = z.infer<typeof InviteListQuerySchema>;

/**
 * Query of `GET /invites/mine/day-pdf` (ADR-055): the caller's invites (host or creator) whose
 * window overlaps `date` (site-local, like the list) as one minimal PDF list: time window, name,
 * mobile (full only with `visitor.mobile_view`) and company of every person still on an invite
 * (removed people and cancelled invites left out). Answers
 * `application/pdf` with a `Content-Disposition` file name; audited
 * `DATA_ACCESS.INVITE_LIST_EXPORTED` (date + counts + `fullMobiles`, never the contents).
 * 403 INVITE_SHARE_DISABLED when `invite.shareDayList` is off; 404 INVITE_DAY_EMPTY when nobody
 * would be on the list (no file, no audit record: nothing is exported).
 */
export const InviteDayPdfQuerySchema = z.object({
  /** The day (YYYY-MM-DD). */
  date: z.iso.date(),
});
/** Day-PDF query. */
export type InviteDayPdfQuery = z.infer<typeof InviteDayPdfQuerySchema>;

/* ----------------------------------------------------------------------------- responses -- */

/** One person on an invite (host view). */
export const InviteVisitorSchema = z.object({
  /** The person's visit (status INVITED until they arrive). */
  visitId: Uuid,
  name: z.string(),
  /** Always present (`98xxxxxx21`; '' once anonymised). */
  mobileMasked: z.string(),
  /**
   * Full number, only for users with `visitor.mobile_view` (hosts hold it by default: they typed
   * it and need to see it to spot a typo). Absent otherwise (ADR-053); show `mobile ?? mobileMasked`.
   */
  mobile: z.string().optional(),
  company: z.string().nullable(),
  email: z.string().nullable(),
  state: z.enum(INVITE_VISITOR_STATES),
  /** The visit status behind `state` (INVITED, PENDING_APPROVAL, CHECKED_IN, …). */
  visitStatus: z.string(),
  badgeNo: z.string().nullable(),
  checkInAt: IsoDateTime.nullable(),
  checkOutAt: IsoDateTime.nullable(),
});
/** An invited person. */
export type InviteVisitor = z.infer<typeof InviteVisitorSchema>;

/** An invite with its people (`GET /invites/:id`, list items and every write response). */
export const InviteSchema = z.object({
  id: Uuid,
  status: z.enum(INVITE_STATUSES),
  site: z.object({ id: Uuid, name: z.string(), timezone: z.string() }),
  gate: z.object({ id: Uuid, name: z.string() }).nullable(),
  visitorType: z.object({ id: Uuid, code: z.string(), name: z.string(), color: z.string() }),
  host: z.object({ id: Uuid, name: z.string(), department: z.string().nullable() }),
  /** Who created it (an admin may invite on a host's behalf). */
  createdBy: z.object({ id: Uuid, name: z.string() }).nullable(),
  expectedFrom: IsoDateTime,
  expectedTo: IsoDateTime,
  purpose: z.string(),
  purposeItemId: Uuid.nullable(),
  note: z.string().nullable(),
  cancelReason: z.string().nullable(),
  cancelledAt: IsoDateTime.nullable(),
  counts: z.object({
    total: z.number().int(),
    invited: z.number().int(),
    arrived: z.number().int(),
    cancelled: z.number().int(),
    noShow: z.number().int(),
  }),
  visitors: z.array(InviteVisitorSchema),
  /** The caller may edit / cancel it (host or creator, or invite.manage) and it is ACTIVE. */
  canEdit: z.boolean(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
/** An invite. */
export type Invite = z.infer<typeof InviteSchema>;

/** `GET /invites/mine` and `GET /invites` response, by `expectedFrom` ascending, ≤ 200. */
export const InviteListResponseSchema = z.object({ items: z.array(InviteSchema) });
/** Invite list response. */
export type InviteListResponse = z.infer<typeof InviteListResponseSchema>;

/* ---------------------------------------------------------------------------- guard side -- */

/** Query of `GET /visits/expected`. */
export const ExpectedVisitQuerySchema = z.object({
  /** Default: the device gate's site, else the user's first site. Must be one of the user's sites. */
  siteId: Uuid.optional(),
  /** Site-local day (YYYY-MM-DD). Default: today at the site. */
  date: z.iso.date().optional(),
  /** Name, mobile or company of the person, or the host's name (case-insensitive contains). */
  q: z.string().trim().max(100).optional(),
});
/** Expected-visits query. */
export type ExpectedVisitQuery = z.infer<typeof ExpectedVisitQuerySchema>;

/**
 * One expected person on the guard's list: everything the host entered, plus where "now" is in
 * the arrival window. To admit, the guard runs the normal check-in pre-filled from this item
 * (name, type, host, purpose; the mobile only masked) and sends `inviteVisitId = visitId` with
 * `POST /visits` (no `mobile` unless the guard changed the number, ADR-053).
 */
export const ExpectedVisitSchema = z.object({
  visitId: Uuid,
  inviteId: Uuid,
  name: z.string(),
  /** Always present (`98xxxxxx21`; '' once anonymised). The guard's card and check-in show this. */
  mobileMasked: z.string(),
  /**
   * Full number, only for users with `visitor.mobile_view` (not the guard, ADR-049, ADR-053). The
   * arrival check-in does not need it: `POST /visits` with `inviteVisitId` and no `mobile` uses
   * the invite's stored number.
   */
  mobile: z.string().optional(),
  company: z.string().nullable(),
  email: z.string().nullable(),
  state: z.enum(INVITE_VISITOR_STATES),
  visitStatus: z.string(),
  visitorType: z.object({ id: Uuid, code: z.string(), name: z.string(), color: z.string() }),
  host: z.object({ id: Uuid, name: z.string(), department: z.string().nullable() }),
  purpose: z.string(),
  purposeItemId: Uuid.nullable(),
  note: z.string().nullable(),
  site: z.object({ id: Uuid, name: z.string() }),
  gate: z.object({ id: Uuid, name: z.string() }).nullable(),
  expectedFrom: IsoDateTime,
  expectedTo: IsoDateTime,
  /** {@link ArrivalWindowState} at the time of the response. */
  arrival: z.enum(ARRIVAL_WINDOW_STATES),
  /** First moment the invite can be used (`expectedFrom − invite.arrivalEarlyMinutes`). */
  arrivalOpensAt: IsoDateTime,
  /** Last moment (`expectedTo + invite.arrivalLateMinutes`). */
  arrivalClosesAt: IsoDateTime,
  /** True when `state` is INVITED, the invite is ACTIVE and `arrival` is EARLY/ON_TIME/LATE. */
  canArrive: z.boolean(),
  /** True when the host's approval will be skipped at arrival (`invite.autoApprove` at the site). */
  autoApprove: z.boolean(),
  /** After arrival: badge number / check-in time (state ARRIVED). */
  badgeNo: z.string().nullable(),
  checkInAt: IsoDateTime.nullable(),
});
/** An expected person on the guard's list. */
export type ExpectedVisit = z.infer<typeof ExpectedVisitSchema>;

/**
 * `GET /visits/expected` response: people whose window overlaps `date` at `siteId`, INVITED and
 * ARRIVED (cancelled people are left out), ordered by `expectedFrom` then name, ≤ 500.
 */
export const ExpectedVisitListSchema = z.object({
  siteId: Uuid,
  date: z.iso.date(),
  items: z.array(ExpectedVisitSchema),
});
/** Expected-visits response. */
export type ExpectedVisitList = z.infer<typeof ExpectedVisitListSchema>;

/**
 * `invite.updated` SSE payload: an invite (or one of its people) changed; the host's invite list
 * and the guard's expected list refetch. Ids only.
 */
export const InviteUpdatedEventSchema = z.object({ inviteId: Uuid, siteId: Uuid });
/** `invite.updated` payload. */
export type InviteUpdatedEvent = z.infer<typeof InviteUpdatedEventSchema>;

/* -------------------------------------------------------------------------- pure helpers -- */

/**
 * Where `now` is in an invited person's arrival window (same answer on the guard's screen and in
 * the API, which enforces it at arrival).
 *
 * @param window - `expectedFrom` / `expectedTo` and the early/late grace in minutes
 *                 (`invite.arrivalEarlyMinutes`, `invite.arrivalLateMinutes`).
 * @param now    - Current time.
 * @returns The state plus the first and last moment the invite can be used.
 */
export function arrivalWindow(
  window: { expectedFrom: Date; expectedTo: Date; earlyMinutes: number; lateMinutes: number },
  now: Date,
): { state: ArrivalWindowState; opensAt: Date; closesAt: Date } {
  const opensAt = new Date(window.expectedFrom.getTime() - window.earlyMinutes * 60_000);
  const closesAt = new Date(window.expectedTo.getTime() + window.lateMinutes * 60_000);
  const t = now.getTime();
  let state: ArrivalWindowState;
  if (t < opensAt.getTime()) state = 'TOO_EARLY';
  else if (t < window.expectedFrom.getTime()) state = 'EARLY';
  else if (t <= window.expectedTo.getTime()) state = 'ON_TIME';
  else if (t <= closesAt.getTime()) state = 'LATE';
  else state = 'MISSED';
  return { state, opensAt, closesAt };
}

/**
 * Whether the guard may use the invite in this window state.
 *
 * @param state - From {@link arrivalWindow}.
 * @returns true for EARLY, ON_TIME and LATE.
 */
export function canArriveIn(state: ArrivalWindowState): boolean {
  return state === 'EARLY' || state === 'ON_TIME' || state === 'LATE';
}

/**
 * Whether someone other than the host created the invite (an admin "on behalf of" the host), so
 * screens and the day PDF show "Created by …". `createdBy` is a user and `host` an employee, so
 * their ids never match: the names are compared (a host's own invite has both names equal).
 *
 * @param invite - The invite's `createdBy` and `host`.
 * @returns The creator when it is not the host, else null.
 */
export function inviteCreatedOnBehalf(
  invite: Pick<Invite, 'createdBy' | 'host'>,
): { id: string; name: string } | null {
  const by = invite.createdBy;
  return by && by.name.trim().toLowerCase() !== invite.host.name.trim().toLowerCase() ? by : null;
}

/**
 * Whether a window is "any time that day" (ADR-057): it starts at 00:00 and ends at 23:59 of the
 * same day in the given time zone.
 *
 * @param from     - `expectedFrom` (ISO string or Date).
 * @param to       - `expectedTo` (ISO string or Date).
 * @param timeZone - The site's IANA zone; omitted = the runtime's own zone (a device at the site).
 * @returns True for a whole-day window.
 */
export function isAllDayWindow(from: string | Date, to: string | Date, timeZone?: string): boolean {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = (d: string | Date) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
  const a = parts(from);
  const b = parts(to);
  return a.day === b.day && a.time === INVITE_ALL_DAY_FROM && b.time === INVITE_ALL_DAY_TO;
}

/**
 * The per-person state of an invited visit from its visit status.
 *
 * @param visitStatus - `visits.status`.
 * @returns INVITED, CANCELLED, NO_SHOW, or ARRIVED for every status reached at the gate.
 */
export function inviteVisitorState(visitStatus: string): InviteVisitorState {
  if (visitStatus === 'INVITED') return 'INVITED';
  if (visitStatus === 'CANCELLED') return 'CANCELLED';
  if (visitStatus === 'NO_SHOW') return 'NO_SHOW';
  return 'ARRIVED';
}

/**
 * The invite status implied by its people (used after every change and by the no-show job).
 * An invite the host cancelled stays CANCELLED; otherwise: someone still INVITED → ACTIVE,
 * someone arrived → COMPLETED, everybody cancelled → CANCELLED, else (no-shows) → EXPIRED.
 *
 * @param current - Stored status (CANCELLED is final).
 * @param states  - The people's states.
 * @returns The status to store.
 */
export function deriveInviteStatus(
  current: InviteStatus,
  states: readonly InviteVisitorState[],
): InviteStatus {
  if (current === 'CANCELLED') return 'CANCELLED';
  if (states.some((s) => s === 'INVITED')) return 'ACTIVE';
  if (states.some((s) => s === 'ARRIVED')) return 'COMPLETED';
  if (states.length > 0 && states.every((s) => s === 'CANCELLED')) return 'CANCELLED';
  return 'EXPIRED';
}
