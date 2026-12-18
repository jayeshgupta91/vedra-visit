/**
 * @file api/checkinFlow.ts
 * @module web/api
 *
 * The check-in flow this guard device must run (`GET /checkin-flow?visitorTypeId=`, permission
 * `visit.checkin`, SYSTEM_DESIGN §5.6). The API picks the most specific active flow for the
 * device's gate and site (type + gate > type + site > type > gate > site > tenant default) and
 * falls back to the built-in default itself. The screen asks twice: once before the visitor type
 * is known (the tenant/site/gate flow) and again after the guard chose the type (a type-specific
 * flow replaces the rest of the steps). The previous answer stays on screen while the second one
 * loads, so the stepper never flickers.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ResolvedCheckinFlow } from '@entrygate/shared';
import { apiRequest } from './client';
import { gateHeaders, useStoredGateId } from './gate';
import { qs } from './visits';

/**
 * @param visitorTypeId - The chosen visitor type, or null before the choice.
 * @returns The query; `data` is undefined while loading or when the API has no such route (the
 *   caller then runs the built-in default flow, so a check-in is never blocked by this call).
 */
export function useCheckinFlow(visitorTypeId: string | null) {
  const gateId = useStoredGateId();
  return useQuery({
    queryKey: ['checkin-flow', gateId, visitorTypeId],
    queryFn: ({ signal }) =>
      apiRequest<ResolvedCheckinFlow>(`/checkin-flow${qs({ visitorTypeId })}`, {
        signal,
        headers: gateHeaders(),
      }),
    placeholderData: keepPreviousData,
    // A published flow reaches open tablets through `config.changed` (live/LiveSync.tsx).
    staleTime: 5 * 60_000,
    retry: false,
  });
}
