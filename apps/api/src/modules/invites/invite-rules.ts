/**
 * @file invite-rules.ts
 * @module invites
 *
 * Pure rules of pre-registration (Phase 2 Step 8, ADR-038), kept out of the service so they are
 * unit-tested without a database:
 *   - {@link checkInviteTiming}: the window checks that need "now" and config (the Zod schema in
 *     @entrygate/shared already checked `to > from` and the 7-day maximum);
 *   - {@link inviteAuditLabel}: the audit entity label (a date and a count, never a name);
 *   - {@link inviteChanges}: the audit diff of an invite edit (purpose / note redacted);
 *   - {@link isInvitePastGrace}: whether the no-show job may close an invite.
 * The arrival-window state itself (`arrivalWindow`) lives in @entrygate/shared so the guard's
 * screen shows exactly what the API enforces.
 */
import { INVITE_PAST_SKEW_MINUTES, InviteErrorCode } from '@entrygate/shared';
import { type AuditChange, diff } from '../audit/audit-diff.js';

/** A failed timing check: error code + message for a 400. */
export interface InviteTimingProblem {
  code: typeof InviteErrorCode.INVITE_WINDOW_INVALID | typeof InviteErrorCode.INVITE_TOO_FAR_AHEAD;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Checks an invite window against the current time and `invite.maxDaysAhead`.
 *
 * @param window       - Requested window.
 * @param now          - Server time.
 * @param maxDaysAhead - `invite.maxDaysAhead` at the invite's site.
 * @param startChanged - false for an edit that keeps the stored start: a running invite (start
 *                       already passed) may still get a later end, a new note, etc.
 * @param allDay       - "Any time that day" (ADR-057): its start is the day's 00:00, so today's
 *                       whole-day invite starts "in the past" by design; only the end is checked.
 * @returns null when acceptable, else the problem.
 */
export function checkInviteTiming(
  window: { expectedFrom: Date; expectedTo: Date },
  now: Date,
  maxDaysAhead: number,
  startChanged = true,
  allDay = false,
): InviteTimingProblem | null {
  const from = window.expectedFrom.getTime();
  const to = window.expectedTo.getTime();
  // A few minutes of slack: the form may have been opened a little while ago.
  if (startChanged && !allDay && from < now.getTime() - INVITE_PAST_SKEW_MINUTES * 60_000) {
    return {
      code: InviteErrorCode.INVITE_WINDOW_INVALID,
      message: 'The visit cannot start in the past. Choose a later time.',
    };
  }
  if (to <= now.getTime()) {
    return {
      code: InviteErrorCode.INVITE_WINDOW_INVALID,
      message: 'The visit window has already ended. Choose a later time.',
    };
  }
  if (from > now.getTime() + maxDaysAhead * 86_400_000) {
    return {
      code: InviteErrorCode.INVITE_TOO_FAR_AHEAD,
      message: `Visits can be booked at most ${maxDaysAhead} days ahead.`,
      details: { maxDaysAhead },
    };
  }
  return null;
}

/**
 * Audit entity label of an invite: the site-local start date and the number of people, never a
 * name (CONVENTIONS §6).
 *
 * @param localStartDate - `expectedFrom` as a site-local YYYY-MM-DD.
 * @param people         - Number of people on the invite.
 * @returns e.g. `Invite 2026-12-19 (3 people)`.
 */
export function inviteAuditLabel(localStartDate: string, people: number): string {
  return `Invite ${localStartDate} (${people} ${people === 1 ? 'person' : 'people'})`;
}

/** The editable fields of an invite, as compared by {@link inviteChanges}. */
export interface InviteEditable {
  expectedFrom: Date;
  expectedTo: Date;
  gateId: string | null;
  purpose: string;
  purposeItemId: string | null;
  note: string | null;
}

/**
 * Audit diff of an invite edit. Times and ids are recorded from→to; the purpose and the note are
 * free text a host typed (may name people), so they appear only as `"[changed]"`.
 *
 * @param before - Stored values.
 * @param after  - New values.
 * @returns The changes; empty = nothing to save.
 */
export function inviteChanges(before: InviteEditable, after: InviteEditable): AuditChange[] {
  const flat = (v: InviteEditable): Record<string, unknown> => ({
    expectedFrom: v.expectedFrom.toISOString(),
    expectedTo: v.expectedTo.toISOString(),
    gateId: v.gateId,
    purpose: v.purpose,
    purposeItemId: v.purposeItemId,
    note: v.note,
  });
  return diff(flat(before), flat(after), { redact: ['purpose', 'note'] });
}

/**
 * Whether an invite's arrival window, including the late grace, has fully passed.
 *
 * @param expectedTo  - End of the window.
 * @param lateMinutes - `invite.arrivalLateMinutes` at the site.
 * @param now         - Current time.
 * @returns true when nobody can arrive on it any more.
 */
export function isInvitePastGrace(expectedTo: Date, lateMinutes: number, now: Date): boolean {
  return now.getTime() > expectedTo.getTime() + lateMinutes * 60_000;
}
