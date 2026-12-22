/**
 * @file api/invites.ts
 * @module web/api
 *
 * TanStack Query hooks for pre-registration / invites (Phase 2 Step 8, ADR-038; contract in
 * packages/shared/src/contracts/invites.ts): the host's "My invites", the admin list, create /
 * change / cancel, and the guard's "Expected today" list (`GET /visits/expected`).
 *
 * Only types are imported from `@entrygate/shared` (erased at build time), so the guard home
 * tile that uses `useExpectedCount` does not pull the Zod schemas into the guard's first download.
 * Lists refresh when the live stream says `invite.updated` / `visit.updated` (live/LiveSync.tsx)
 * and otherwise poll every `live.pollSeconds` (`useLivePollMs`), SYSTEM_DESIGN §5.9.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CancelInvite,
  CreateInvite,
  ExpectedVisit,
  ExpectedVisitList,
  Invite,
  InviteListResponse,
  InviteStatus,
  UpdateInvite,
} from '@entrygate/shared';
import { contentDispositionFilename } from '@/lib/download';
import { useLivePollMs } from '@/live/liveStatus';
import { apiRequest } from './client';
import { gateHeaders } from './gate';

/** Query-string builder (kept local: `api/visits.ts` is not needed on the guard home route). */
function qs(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** Root query key of every invite list and detail (invalidated by the live stream). */
export const INVITES_KEY = ['invites'] as const;

/** Filters of the invite lists. */
export interface InviteFilters {
  /** First day, `YYYY-MM-DD` (default: server decides = today). */
  from?: string;
  /** Last day, `YYYY-MM-DD`. */
  to?: string;
  status?: InviteStatus;
  /** Admin list only. */
  siteId?: string;
  /** Admin list only: person, company or host name. */
  q?: string;
}

/**
 * The host's invites of one day as a PDF (`GET /invites/mine/day-pdf`, ADR-055), to share or
 * save. Not a query: it is made on demand and never cached (personal data).
 *
 * @param date - The day, `YYYY-MM-DD`.
 * @returns The PDF and the file name the server chose.
 * @sideeffect The server audits it (`DATA_ACCESS.INVITE_LIST_EXPORTED`).
 */
export async function fetchInviteDayPdf(date: string): Promise<{ blob: Blob; fileName: string }> {
  let disposition: string | null = null;
  const blob = await apiRequest<Blob>(`/invites/mine/day-pdf${qs({ date })}`, {
    responseType: 'blob',
    onHeaders: (h) => {
      disposition = h.get('Content-Disposition');
    },
  });
  return { blob, fileName: contentDispositionFilename(disposition, `invites_${date}.pdf`) };
}

/** The host's invites (`GET /invites/mine`): the ones they host or created. */
export function useMyInvites(filters: InviteFilters, enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: [...INVITES_KEY, 'mine', filters],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<InviteListResponse>(
          `/invites/mine${qs({ from: filters.from, to: filters.to, status: filters.status })}`,
          { signal },
        )
      ).items,
    enabled,
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** Every invite of the organisation (`GET /invites`, `invite.manage`). */
export function useAllInvites(filters: InviteFilters, enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: [...INVITES_KEY, 'all', filters],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<InviteListResponse>(
          `/invites${qs({
            from: filters.from,
            to: filters.to,
            status: filters.status,
            siteId: filters.siteId,
            q: filters.q,
          })}`,
          { signal },
        )
      ).items,
    enabled,
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** After any invite write: refresh the invite lists and the guard's expected list. */
function useRefreshInvites(): () => void {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: INVITES_KEY });
    void qc.invalidateQueries({ queryKey: ['visits', 'expected'] });
  };
}

/** `POST /invites`. The host defaults to the caller's own employee; an admin passes `hostEmployeeId`. */
export function useCreateInvite() {
  const refresh = useRefreshInvites();
  return useMutation({
    mutationFn: (body: CreateInvite) => apiRequest<Invite>('/invites', { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** `PUT /invites/:id`: window, purpose, note and gate of an ACTIVE invite. */
export function useUpdateInvite() {
  const refresh = useRefreshInvites();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateInvite }) =>
      apiRequest<Invite>(`/invites/${id}`, { method: 'PUT', body }),
    onSuccess: refresh,
  });
}

/** `POST /invites/:id/cancel`: the whole invite. */
export function useCancelInvite() {
  const refresh = useRefreshInvites();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CancelInvite }) =>
      apiRequest<Invite>(`/invites/${id}/cancel`, { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** `POST /invites/:id/visitors/:visitId/cancel`: one person. */
export function useCancelInviteVisitor() {
  const refresh = useRefreshInvites();
  return useMutation({
    mutationFn: ({ id, visitId, body }: { id: string; visitId: string; body: CancelInvite }) =>
      apiRequest<Invite>(`/invites/${id}/visitors/${visitId}/cancel`, { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** Parameters of the guard's expected list. */
export interface ExpectedParams {
  /** Site; omitted = the device gate's site (the server decides). */
  siteId?: string;
  /** Site-local day, `YYYY-MM-DD`; omitted = today. */
  date?: string;
  /** Name, mobile, company or host. */
  q?: string;
}

/**
 * The guard's "Expected today" list (`GET /visits/expected`, `visit.checkin`). Sends the device's
 * gate so the server can default the site. Refreshed by the live stream (key under `['visits']`).
 */
export function useExpectedVisits(params: ExpectedParams, enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['visits', 'expected', params.siteId ?? '', params.date ?? '', params.q ?? ''],
    queryFn: ({ signal }) =>
      apiRequest<ExpectedVisitList>(
        `/visits/expected${qs({ siteId: params.siteId, date: params.date, q: params.q })}`,
        { signal, headers: gateHeaders() },
      ),
    enabled,
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** Whether a person on the expected list is still waiting at the gate. */
export function isWaiting(item: Pick<ExpectedVisit, 'state'>): boolean {
  return item.state === 'INVITED';
}

/** The number of people still expected today (the guard home tile). `null` until known. */
export function useExpectedCount(enabled = true): number | null {
  const query = useExpectedVisits({}, enabled);
  if (!query.data) return null;
  return query.data.items.filter(isWaiting).length;
}
