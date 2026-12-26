/**
 * @file visit-state.ts
 * @module visits
 *
 * The visit state machine (SYSTEM_DESIGN §7.1) as pure data + functions, so it is unit-tested
 * without a database and `VisitsService.transition()` is the only place that applies it.
 *
 *   (new) ─► PENDING_APPROVAL ─► CHECKED_IN ─► CHECKED_OUT
 *     │            ├──────────► REJECTED
 *     │            └──────────► EXPIRED           (nobody answered by day end, PENDING_EXPIRY job)
 *     ├──────────────────────► CHECKED_IN
 *     └──────────────────────► BLOCKED            (watchlist BLOCK at the gate)
 *   INVITED (Phase 2 pre-registration, ADR-038) ─► PENDING_APPROVAL | CHECKED_IN | BLOCKED
 *                                                  (the arrival = the normal check-in)
 *                                               └► CANCELLED (host) | NO_SHOW (INVITE_EXPIRY job)
 *
 * CHECKED_OUT, REJECTED, BLOCKED, EXPIRED, CANCELLED and NO_SHOW are final, with ONE exception kept outside the table: a
 * check-out undone within `visit.checkoutUndoSeconds` (Step 6, ADR-034) moves CHECKED_OUT back to
 * CHECKED_IN through {@link checkoutUndoWindow} and VisitsService.undoCheckout only, so no other
 * code path can re-open a closed visit.
 */
import { VisitStatus } from '@entrygate/shared';
import { localDate, startOfLocalDay } from '../../common/time/zoned.js';

/** Allowed moves per current status. `null` = a visit being created. */
export const VISIT_TRANSITIONS: Readonly<Record<VisitStatus | 'NEW', readonly VisitStatus[]>> = {
  NEW: [VisitStatus.PENDING_APPROVAL, VisitStatus.CHECKED_IN, VisitStatus.BLOCKED],
  [VisitStatus.INVITED]: [
    VisitStatus.PENDING_APPROVAL,
    VisitStatus.CHECKED_IN,
    VisitStatus.BLOCKED,
    VisitStatus.CANCELLED,
    VisitStatus.NO_SHOW,
  ],
  [VisitStatus.PENDING_APPROVAL]: [
    VisitStatus.CHECKED_IN,
    VisitStatus.REJECTED,
    VisitStatus.EXPIRED,
  ],
  [VisitStatus.CHECKED_IN]: [VisitStatus.CHECKED_OUT],
  [VisitStatus.CHECKED_OUT]: [],
  [VisitStatus.REJECTED]: [],
  [VisitStatus.BLOCKED]: [],
  [VisitStatus.CANCELLED]: [],
  [VisitStatus.NO_SHOW]: [],
  [VisitStatus.EXPIRED]: [],
};

/**
 * @param from - Current status, or null for a new visit.
 * @param to   - Target status.
 * @returns true when the move is allowed.
 */
export function canTransition(from: VisitStatus | null, to: VisitStatus): boolean {
  return VISIT_TRANSITIONS[from ?? 'NEW'].includes(to);
}

/** Thrown for a move the state machine does not allow (→ 409 INVALID_STATE). */
export class InvalidTransitionError extends Error {
  /**
   * @param from - Current status (null = new).
   * @param to   - Requested status.
   */
  constructor(
    readonly from: VisitStatus | null,
    readonly to: VisitStatus,
  ) {
    super(`Visit cannot move from ${from ?? 'NEW'} to ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

/**
 * @param from - Current status (null = new).
 * @param to   - Target status.
 * @throws InvalidTransitionError when the move is not allowed.
 */
export function assertTransition(from: VisitStatus | null, to: VisitStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/**
 * Overstay is derived, never stored (db-engineer decision): checked in and past the expected
 * check-out time.
 *
 * @param visit - Status and expected check-out.
 * @param now   - Current time.
 * @returns true when overstaying.
 */
export function isOverstay(
  visit: { status: string; expectedOutAt: Date | null },
  now: Date = new Date(),
): boolean {
  return (
    visit.status === VisitStatus.CHECKED_IN && !!visit.expectedOutAt && now > visit.expectedOutAt
  );
}

/**
 * Until when a check-out may be undone.
 *
 * @param visit         - Status and check-out time.
 * @param windowSeconds - `visit.checkoutUndoSeconds` (0 = undo switched off).
 * @returns The deadline, or null when the visit is not checked out or undo is off.
 */
export function checkoutUndoWindow(
  visit: { status: string; checkOutAt: Date | null },
  windowSeconds: number,
): Date | null {
  if (visit.status !== VisitStatus.CHECKED_OUT || !visit.checkOutAt || windowSeconds <= 0) return null;
  return new Date(visit.checkOutAt.getTime() + windowSeconds * 1000);
}

/**
 * A request is never expired before it waited this long, so a visitor who arrives at 23:50 does
 * not lose the request ten minutes later. A fixed floor, not a setting: whether requests expire
 * at all is `visit.expirePendingAtDayEnd`.
 */
export const PENDING_EXPIRY_MIN_MINUTES = 60;

/**
 * Which waiting requests are over: made on an earlier local day of the site AND at least
 * {@link PENDING_EXPIRY_MIN_MINUTES} ago.
 *
 * @param now      - Current time.
 * @param timezone - Site timezone.
 * @returns Requests made before this moment expire.
 */
export function pendingExpiryCutoff(now: Date, timezone: string): Date {
  const today = startOfLocalDay(localDate(now, timezone), timezone);
  // "At least 60 minutes" includes exactly 60; the comparison is "before", hence the 1 ms.
  const waited = now.getTime() - PENDING_EXPIRY_MIN_MINUTES * 60_000 + 1;
  return new Date(Math.min(today.getTime(), waited));
}

/** Tolerated device clock lead for `clientCheckedOutAt`. */
export const CLIENT_CLOCK_SKEW_MS = 2 * 60_000;

/**
 * Which check-out time to record for an (offline-queued) check-out: the device's time when it
 * is plausible, else the server's. Plausible = not before check-in, at most
 * {@link CLIENT_CLOCK_SKEW_MS} ahead of the server, and not older than `maxHours`.
 *
 * @param input - Server time, check-in time, the client's claim and `visit.offlineCheckoutMaxHours`.
 * @returns The time to store and whether the client's time was used.
 */
export function effectiveCheckoutTime(input: {
  serverNow: Date;
  checkInAt: Date | null;
  clientAt: Date | null;
  maxHours: number;
}): { at: Date; usedClientTime: boolean } {
  const c = input.clientAt;
  if (!c || Number.isNaN(c.getTime())) return { at: input.serverNow, usedClientTime: false };
  const now = input.serverNow.getTime();
  const ok =
    c.getTime() <= now + CLIENT_CLOCK_SKEW_MS &&
    c.getTime() >= now - input.maxHours * 3_600_000 &&
    (!input.checkInAt || c.getTime() >= input.checkInAt.getTime());
  if (!ok) return { at: input.serverNow, usedClientTime: false };
  // A clock slightly ahead is clamped to the server time (a check-out is never in the future).
  return { at: new Date(Math.min(c.getTime(), now)), usedClientTime: true };
}
