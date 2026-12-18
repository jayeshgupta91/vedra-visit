/**
 * @file api/checkoutUndo.ts
 * @module web/api
 *
 * Mutation for undoing a check-out made by mistake (`POST /visits/:id/checkout/undo`, permission
 * `visit.checkout`, ROADMAP Step 6, ADR-034). The body is `{ reason }` (5 to 300 characters,
 * audited `VISIT.CHECKOUT_UNDONE`). The window is `visit.checkoutUndoSeconds`; the end of it comes
 * from `VisitDetail.checkoutUndoUntil`. Errors: 409 `UNDO_WINDOW_PASSED`, 409 `INVALID_STATE`.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { UndoCheckout, VisitSummary } from '@entrygate/shared';
import { apiRequest } from './client';

/** Minimum and maximum length of the undo reason (the `UndoCheckoutSchema` bounds). */
export const UNDO_REASON_MIN = 5;
/** See {@link UNDO_REASON_MIN}. */
export const UNDO_REASON_MAX = 300;

/**
 * Restores a checked-out visit to CHECKED_IN with its old badge.
 *
 * @returns A mutation taking `{ id, reason }`; on success every visit list and detail refetches.
 */
export function useUndoCheckout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string } & UndoCheckout) =>
      apiRequest<VisitSummary>(`/visits/${id}/checkout/undo`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}
