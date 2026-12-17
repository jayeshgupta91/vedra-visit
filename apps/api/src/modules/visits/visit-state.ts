/**
 * @file visit-state.ts
 * @module visits
 *
 * The visit state machine (SYSTEM_DESIGN §7.1) as pure data + functions, so it is unit-tested
 * without a database and `VisitsService.transition()` is the only place that applies it.
 *
 *   (new) ─► PENDING_APPROVAL ─► CHECKED_IN ─► CHECKED_OUT
 *     │            └──────────► REJECTED
 *     ├──────────────────────► CHECKED_IN
 *     └──────────────────────► BLOCKED            (watchlist BLOCK at the gate)
 *   INVITED (Phase 2 pre-registration) ─► PENDING_APPROVAL | CHECKED_IN | BLOCKED
 *
 * CHECKED_OUT, REJECTED and BLOCKED are final.
 */
import { VisitStatus } from '@entrygate/shared';

/** Allowed moves per current status. `null` = a visit being created. */
export const VISIT_TRANSITIONS: Readonly<Record<VisitStatus | 'NEW', readonly VisitStatus[]>> = {
  NEW: [VisitStatus.PENDING_APPROVAL, VisitStatus.CHECKED_IN, VisitStatus.BLOCKED],
  [VisitStatus.INVITED]: [
    VisitStatus.PENDING_APPROVAL,
    VisitStatus.CHECKED_IN,
    VisitStatus.BLOCKED,
  ],
  [VisitStatus.PENDING_APPROVAL]: [VisitStatus.CHECKED_IN, VisitStatus.REJECTED],
  [VisitStatus.CHECKED_IN]: [VisitStatus.CHECKED_OUT],
  [VisitStatus.CHECKED_OUT]: [],
  [VisitStatus.REJECTED]: [],
  [VisitStatus.BLOCKED]: [],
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
