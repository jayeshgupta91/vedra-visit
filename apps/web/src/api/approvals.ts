/**
 * @file api/approvals.ts
 * @module web/api
 *
 * TanStack Query hook for a visit's approval chain (`GET /approvals/visit/:visitId`, contract
 * `ApprovalChain` in packages/shared/src/contracts/approvals.ts, ADR-034). Used by the guard's
 * waiting screen and the host's approval cards. The decision calls themselves stay in
 * `api/visits.ts` (`useDecide`, `useOverride`). Permission: `approval.decide` or `visit.view`.
 *
 * The key starts with `['approvals']`, so the live stream's `approval.*` events and the decision
 * mutations refresh it without extra wiring (live/LiveSync.tsx).
 */
import { useQuery } from '@tanstack/react-query';
import type { ApprovalChain } from '@entrygate/shared';
import { useLivePollMs } from '@/live/liveStatus';
import { apiRequest } from './client';

/**
 * The approval chain of one visit: steps, who may decide, due times, decisions.
 *
 * @param visitId - Visit id; the query stays disabled while undefined.
 * @param enabled - Extra switch (e.g. only while the visit is pending).
 * @returns The query; `data` is null-free once loaded.
 */
export function useApprovalChain(visitId: string | undefined, enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['approvals', 'chain', visitId],
    queryFn: ({ signal }) => apiRequest<ApprovalChain>(`/approvals/visit/${visitId}`, { signal }),
    enabled: !!visitId && enabled,
    refetchInterval: pollMs,
    staleTime: 0,
  });
}
