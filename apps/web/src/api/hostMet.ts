/**
 * @file api/hostMet.ts
 * @module web/api
 *
 * Mutation for "Met host" (`POST /visits/:id/met`, permission `approval.decide`, ADR-050): the
 * visit's own host confirms in one tap that the visitor has met them. No body. Idempotent on the
 * server (a second tap returns the same time). Audited `VISIT.HOST_MET`; the server's
 * `visit.updated` event makes the guard's lists refetch. Errors: 403 `NOT_YOUR_VISIT`,
 * 403 `HOST_MEET_DISABLED`, 409 `INVALID_STATE` (the visitor is no longer inside).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { VisitSummary } from '@entrygate/shared';
import { apiRequest } from './client';

/**
 * Marks a visit as "met" by its host.
 *
 * @returns A mutation taking the visit id; on success every visit list and detail refetches.
 */
export function useMarkHostMet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<VisitSummary>(`/visits/${encodeURIComponent(id)}/met`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
    },
  });
}
