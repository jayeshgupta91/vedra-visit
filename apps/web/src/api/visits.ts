/**
 * @file api/visits.ts
 * @module web/api
 *
 * TanStack Query hooks for the demo-track API (docs/DEMO_PLAN.md §3, contracts in
 * packages/shared/src/contracts/visits.ts): visitor types and forms, hosts, visitor lookup,
 * photos, visits, approvals, dashboard and the audit viewer (reports: api/reports.ts). Components never call
 * `apiRequest` for these; they use the hooks, so keys, polling intervals and invalidation live in
 * one place. Live screens refresh when the live stream says so (live/LiveSync.tsx) and otherwise poll
 * every `live.pollSeconds` of the config snapshot (`useLivePollMs`), SYSTEM_DESIGN §5.9.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type ApprovalDecision,
  type AuditIntegrity,
  type AuditLogPage,
  type Checkout,
  type CreateVisit,
  type DashboardToday,
  type EmployeeSummary,
  type FormDefinition,
  type HostVisitPage,
  type VisitDetail,
  type VisitorIdentifierConfig,
  type VisitListResponse,
  type VisitorLookupResponse,
  type VisitorType,
  type VisitorTypeUpsert,
  type VisitSummary,
} from '@entrygate/shared';
import { ApiRequestError, apiRequest, isConnectionError } from './client';
import { gateHeaders } from './gate';
import { isSentToNextApprover, showDecisionNotice } from '@/features/ring/decisionNotice';
import { useLivePollMs } from '@/live/liveStatus';
import { queueCheckout } from '@/offline/offlineSync';

/** Builds a query string from defined, non-empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * The contract does not say whether the non-visit lists (`/visitor-types`, `/admin/visitor-types`,
 * `/employees`) are a bare array or `{ items }`; accept both so either backend shape works.
 */
export function unwrapList<T>(response: T[] | { items: T[] }): T[] {
  return Array.isArray(response) ? response : response.items;
}

/* ------------------------------------------------------------ visitor types and forms -- */

/** Active visitor types with their published form (guard check-in). */
export function useVisitorTypes() {
  return useQuery({
    queryKey: ['visitor-types'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<VisitorType[] | { items: VisitorType[] }>('/visitor-types', { signal }),
      ),
    staleTime: 60_000,
  });
}

/** All visitor types including inactive ones (admin; `config.manage`). */
export function useAdminVisitorTypes() {
  return useQuery({
    queryKey: ['admin-visitor-types'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<VisitorType[] | { items: VisitorType[] }>('/admin/visitor-types', {
          signal,
        }),
      ),
    staleTime: 0,
  });
}

/** Creates (no id) or updates (id) a visitor type's settings. */
export function useSaveVisitorType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: VisitorTypeUpsert }) =>
      apiRequest<VisitorType>(id ? `/admin/visitor-types/${id}` : '/admin/visitor-types', {
        method: id ? 'PUT' : 'POST',
        body,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-visitor-types'] });
      void qc.invalidateQueries({ queryKey: ['visitor-types'] });
    },
  });
}

/** Publishes a NEW form version for a visitor type (`PUT /admin/visitor-types/:id/form`). */
export function usePublishForm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, definition }: { id: string; definition: FormDefinition }) =>
      apiRequest<VisitorType>(`/admin/visitor-types/${id}/form`, {
        method: 'PUT',
        body: { definition },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-visitor-types'] });
      void qc.invalidateQueries({ queryKey: ['visitor-types'] });
    },
  });
}

/* --------------------------------------------------------------------- hosts, visitors -- */

/** Host picker: employees matching `search` (empty = recent/first hosts). */
export function useEmployees(search: string, enabled = true) {
  return useQuery({
    queryKey: ['employees', search],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<EmployeeSummary[] | { items: EmployeeSummary[] }>(
          `/employees${qs({ search, limit: 8 })}`,
          { signal },
        ),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
  });
}

/**
 * Repeat-visitor lookup by the configured identifier (ADR-024).
 *
 * @param identifier - The NORMALISED identifier (see normalizeVisitorIdentifier), or null while
 *   the guard is still typing: the query then stays disabled.
 */
export function useVisitorLookup(identifier: string | null) {
  return useQuery({
    queryKey: ['visitor-lookup', identifier],
    queryFn: ({ signal }) =>
      apiRequest<VisitorLookupResponse>(`/visitors/lookup${qs({ identifier })}`, { signal }),
    enabled: !!identifier,
    staleTime: 0,
    gcTime: 60_000,
  });
}

/**
 * The tenant's visitor-identifier setting (`GET /settings/visitor-identifier`, any signed-in
 * user). Falls back to the mobile-number default when the API does not have the endpoint yet, so
 * the guard screen keeps working.
 */
export function useVisitorIdentifierConfig() {
  return useQuery({
    queryKey: ['settings', 'visitor-identifier'],
    queryFn: async ({ signal }) => {
      try {
        return await apiRequest<VisitorIdentifierConfig>('/settings/visitor-identifier', {
          signal,
        });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404)
          return DEFAULT_VISITOR_IDENTIFIER;
        throw error;
      }
    },
    staleTime: 10 * 60_000,
  });
}

/** Saves the visitor-identifier setting (`config.manage`; 409 SETTING_UNCHANGED when nothing changed). */
export function useSaveVisitorIdentifier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: VisitorIdentifierConfig) =>
      apiRequest<VisitorIdentifierConfig>('/admin/settings/visitor-identifier', {
        method: 'PUT',
        body,
      }),
    onSuccess: (saved) => {
      qc.setQueryData(['settings', 'visitor-identifier'], saved);
      void qc.invalidateQueries({ queryKey: ['visitor-lookup'] });
    },
  });
}

/** Uploads a visitor photo (JPEG blob) and resolves with the file id. */
export function useUploadPhoto() {
  return useMutation({
    mutationFn: async (blob: Blob) => {
      const form = new FormData();
      form.append('file', blob, 'visitor.jpg');
      return apiRequest<{ id: string }>('/files?kind=VISITOR_PHOTO', {
        method: 'POST',
        body: form,
      });
    },
  });
}

/** Fetches a protected file (needs the Bearer token, so not an `<img src>`). */
export function fetchFileBlob(id: string, signal?: AbortSignal): Promise<Blob> {
  return apiRequest<Blob>(`/files/${id}`, { responseType: 'blob', signal });
}

/**
 * Asks the server before a PDF of the visitor pass is made (ADR-064).
 *
 * @param id - Visit id.
 * @throws ApiRequestError 403 BADGE_SHARE_DISABLED, 404 VISIT_NOT_FOUND, 409 INVALID_STATE.
 * @sideeffect The server audits it (`VISIT.BADGE_PDF_CREATED`).
 */
export function recordBadgePdf(id: string): Promise<void> {
  return apiRequest<void>(`/visits/${encodeURIComponent(id)}/badge/pdf`, { method: 'POST' });
}

/* -------------------------------------------------------------------------------- visits -- */

/** Check-in. Sends the selected gate; the result is CHECKED_IN or PENDING_APPROVAL. */
export function useCreateVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateVisit) =>
      apiRequest<VisitSummary>('/visits', { method: 'POST', body, headers: gateHeaders() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
    },
  });
}

/**
 * One visit with its answers and approvals.
 *
 * @param id - Visit id.
 * @param poll - Keep it current (the guard's waiting screen): refetch every `live.pollSeconds`, or
 *   slowly while the live stream is up. False = fetch once.
 */
export function useVisit(id: string | undefined, poll = false) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['visits', 'detail', id],
    queryFn: ({ signal }) => apiRequest<VisitDetail>(`/visits/${id}`, { signal }),
    enabled: !!id,
    refetchInterval: poll ? pollMs : false,
    staleTime: 0,
  });
}

/** Visits currently inside (evacuation list), kept current by the live stream or polling. */
export function useInside() {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['visits', 'inside'],
    queryFn: async ({ signal }) =>
      (await apiRequest<VisitListResponse>('/visits/inside', { signal })).items,
    refetchInterval: pollMs,
    staleTime: 0,
  });
}

/** Filters of the visit log. */
export interface VisitFilters {
  from?: string;
  to?: string;
  status?: string;
  q?: string;
}

/** Visit log / search (`GET /visits`), newest first, max 200. */
export function useVisitList(filters: VisitFilters, enabled = true) {
  return useQuery({
    queryKey: ['visits', 'list', filters],
    queryFn: async ({ signal }) =>
      (await apiRequest<VisitListResponse>(`/visits${qs({ ...filters })}`, { signal })).items,
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 5000,
  });
}

/** Checks a visitor out by QR token or visit id. */
export function useCheckout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ badgeNo, ...body }: Checkout & { badgeNo?: string | null }) => {
      try {
        return await apiRequest<VisitSummary>('/visits/checkout', {
          method: 'POST',
          body,
          headers: gateHeaders(),
        });
      } catch (error) {
        // No answer from the server: keep the check-out on this device and send it later. It is
        // done here, not in the screen's `onError`, which TanStack Query skips once the guard has
        // left the page. A timeout may have gone through; the later send then gets "already
        // checked out", which the queue treats as success.
        if (!isConnectionError(error)) throw error;
        const { pending } = await queueCheckout({ body, badgeNo });
        throw new CheckoutQueuedError(error, pending);
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
    },
  });
}

/**
 * The check-out could not be sent and is now in the offline queue (nothing is confirmed yet).
 * It keeps the connection error's status 0 and code.
 */
export class CheckoutQueuedError extends ApiRequestError {
  /** Check-outs waiting to be sent, this one included. */
  readonly pending: number;

  constructor(cause: ApiRequestError, pending: number) {
    super(cause.status, cause.code, cause.message);
    this.pending = pending;
  }
}

/** Admits a pending visit without the host's answer; the reason is mandatory. */
export function useOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      apiRequest<VisitSummary>(`/visits/${id}/override`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
    },
  });
}

/* ----------------------------------------------------------------------------- approvals -- */

/** The host's pending approvals, current within seconds (this is what makes the phone ring). */
export function useApprovalsMine(enabled = true) {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['approvals', 'mine'],
    queryFn: async ({ signal }) =>
      (await apiRequest<VisitListResponse>('/approvals/mine', { signal })).items,
    enabled,
    refetchInterval: pollMs,
    refetchIntervalInBackground: true,
    staleTime: 0,
  });
}

/** Search and filters of the host's visitors; empty = all. */
export interface MyVisitFilters {
  /** Name or mobile number. */
  q?: string;
  status?: string;
  /** Local dates (`YYYY-MM-DD`), both included. */
  from?: string;
  to?: string;
}

/** Whether anything limits the host's list. */
export function isFiltered(f: MyVisitFilters): boolean {
  return Boolean(f.q?.trim() || f.status || f.from || f.to);
}

/**
 * All of the host's visitors (or those matching `filters`), newest first, loaded page by page as the host scrolls
 * (`GET /visits/mine`, ADR-062). A `null` page means the API does not have the endpoint yet
 * (404): the host home then falls back to pending + this session's decisions.
 */
export function useMyVisits(filters: MyVisitFilters = {}) {
  const pollMs = useLivePollMs();
  return useInfiniteQuery({
    queryKey: ['visits', 'mine', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await apiRequest<HostVisitPage>(
          `/visits/mine${qs({ ...filters, cursor: pageParam, limit: 20 })}`,
          { signal },
        );
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
    getNextPageParam: (last) => last?.nextCursor ?? undefined,
    // The old list stays while a new search loads, so the screen does not jump.
    placeholderData: keepPreviousData,
    // A refetch reloads every loaded page, so poll slowly once the host has scrolled down.
    refetchInterval: (query) =>
      (query.state.data?.pages.length ?? 0) > 1 ? Math.max(pollMs, 60_000) : pollMs,
    staleTime: 0,
  });
}

/** Decisions this host made since the page was opened (in-memory, see useDecide). */
export function useDecidedVisits(): VisitSummary[] {
  return (
    useQuery<VisitSummary[]>({
      queryKey: ['host', 'decided'],
      queryFn: () => [],
      staleTime: Infinity,
      gcTime: Infinity,
    }).data ?? []
  );
}

/**
 * Approve or reject a pending visit (`POST /approvals/:visitId/decision`). In a SEQUENTIAL chain an
 * approval only answers the host's own step: the response is still PENDING_APPROVAL, which shows
 * the "sent to the next approver" notice (audit `APPROVAL.STEP_APPROVED`). 404 APPROVAL_NOT_YOURS
 * means no open step is left for this user (someone else answered first).
 */
export function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ visitId, ...body }: ApprovalDecision & { visitId: string }) =>
      apiRequest<VisitSummary>(`/approvals/${visitId}/decision`, { method: 'POST', body }),
    onSuccess: (visit, variables) => {
      if (isSentToNextApprover(variables.decision, visit.status))
        showDecisionNotice('NEXT_APPROVER');
      // Remember the decision for the host's 'decided today' list: the contract has no host-scoped
      // visit list (hosts lack visit.view), so this session's decisions are kept in memory only.
      qc.setQueryData<VisitSummary[]>(['host', 'decided'], (prev) => [
        visit,
        ...(prev ?? []).filter((v) => v.id !== visit.id),
      ]);
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['visits'] });
    },
  });
}

/* ------------------------------------------------------------------------------ dashboard -- */

/** Dashboard counters + 7-day series, refreshed with the live stream or on the poll interval. */
export function useDashboard() {
  const pollMs = useLivePollMs();
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: ({ signal }) => apiRequest<DashboardToday>('/dashboard/today', { signal }),
    refetchInterval: Math.max(pollMs, 15_000),
    staleTime: 5000,
  });
}

/* ------------------------------------------------------------------------------- audit -- */

/** Filters of the audit log. */
export interface AuditFilters {
  from?: string;
  to?: string;
  category?: string;
  action?: string;
  q?: string;
  /** Only records made by this user (audit log filter, ADR-034). */
  actorId?: string;
}

/** Audit log with cursor paging ("Load more"). */
export function useAuditLogs(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: ['audit', 'logs', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      apiRequest<AuditLogPage>(`/audit/logs${qs({ ...filters, cursor: pageParam, limit: 50 })}`, {
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 0,
  });
}

/** Full timeline of one entity (e.g. a visit), oldest first. */
export function useEntityTimeline(entity: string, id: string | undefined) {
  return useQuery({
    queryKey: ['audit', 'entity', entity, id],
    queryFn: ({ signal }) => apiRequest<AuditLogPage>(`/audit/entity/${entity}/${id}`, { signal }),
    enabled: !!id,
    staleTime: 0,
  });
}

/** Query key of the latest integrity checkpoint (shared by the status query and the verify mutation). */
const INTEGRITY_KEY = ['audit', 'integrity'] as const;

/**
 * The latest integrity checkpoint (`GET /audit/integrity`, audit.view): the result of the last
 * verification, or `null` when the chain was never verified.
 */
export function useIntegrityStatus() {
  return useQuery({
    queryKey: INTEGRITY_KEY,
    queryFn: ({ signal }) => apiRequest<AuditIntegrity | null>('/audit/integrity', { signal }),
    staleTime: 0,
  });
}

/**
 * Runs the audit hash-chain verification now (`POST /audit/integrity/verify`). The server allows
 * 3 runs per tenant per minute (429 RATE_LIMITED, `details.retryAfterSeconds`); the new
 * checkpoint replaces the cached "latest" so the Integrity page updates without a refetch.
 */
export function useVerifyIntegrity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<AuditIntegrity>('/audit/integrity/verify', { method: 'POST' }),
    onSuccess: (checkpoint) => qc.setQueryData(INTEGRITY_KEY, checkpoint),
  });
}
