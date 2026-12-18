/**
 * @file pages/guard/checkin/inviteErrors.ts
 * @module web/pages/guard/checkin
 *
 * Which API errors of an invited check-in the `InviteArrivalError` banner explains itself (kept
 * apart from the component so Fast Refresh works).
 */
import { ApiRequestError } from '@/api/client';

/** Whether this error is one the invite arrival explains itself. */
export function isInviteArrivalError(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.code === 'INVITE_MISMATCH' ||
      error.code === 'INVITE_NOT_ARRIVABLE' ||
      error.code === 'INVITE_NOT_ACTIVE' ||
      error.code === 'INVITE_VISITOR_NOT_FOUND')
  );
}
