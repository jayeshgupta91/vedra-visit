/**
 * @file api/security.ts
 * @module web/api
 *
 * TanStack Query hooks for the security supervisor and auditor features (contract:
 * packages/shared/src/contracts/security.ts, ADR-026):
 *   - the watchlist (`watchlist.manage`): list, add, edit, activate / deactivate;
 *   - editing a visit and extending a stay (`visit.edit`): `PATCH /visits/:id`;
 *   - the audit export (`audit.export`): an authenticated download, like the report export.
 * Every write also refreshes what it affects: a visit edit refreshes the visit, "inside now", the
 * log and the dashboard (an extended overstayer turns back to normal); an export refreshes the audit
 * log because the export is itself recorded there. No personal data is put in a query key.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateWatchlistEntry,
  EditVisit,
  SetWatchlistStatus,
  UpdateWatchlistEntry,
  VisitDetail,
  WatchlistEntry,
  WatchlistListResponse,
  WatchlistQuery,
} from '@entrygate/shared';
import { contentDispositionFilename, saveBlob } from '@/lib/download';
import { apiRequest } from './client';
import { qs } from './visits';

const WATCHLIST_KEY = ['watchlist'] as const;

/* --------------------------------------------------------------------------- watchlist -- */

/** The watchlist, filtered on the server (`GET /watchlist`). */
export function useWatchlist(filters: WatchlistQuery) {
  return useQuery({
    queryKey: [...WATCHLIST_KEY, filters],
    queryFn: ({ signal }) =>
      apiRequest<WatchlistListResponse>(
        `/watchlist${qs({ search: filters.search, action: filters.action, active: filters.active })}`,
        { signal },
      ),
    select: (data) => data.items,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/**
 * Adds a person to the watchlist (`POST /watchlist`). `gcTime: 0` drops the mutation (and the ID
 * number in its variables) as soon as no component observes it.
 */
export function useCreateWatchlistEntry() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: CreateWatchlistEntry) =>
      apiRequest<WatchlistEntry>('/watchlist', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: WATCHLIST_KEY }),
  });
}

/** Edits name, action and reason (`PUT /watchlist/:id`); identifiers are fixed. */
export function useUpdateWatchlistEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateWatchlistEntry }) =>
      apiRequest<WatchlistEntry>(`/watchlist/${id}`, { method: 'PUT', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: WATCHLIST_KEY }),
  });
}

/** Deactivates or reactivates an entry with a reason (`POST /watchlist/:id/status`). */
export function useSetWatchlistStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: SetWatchlistStatus }) =>
      apiRequest<WatchlistEntry>(`/watchlist/${id}/status`, { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: WATCHLIST_KEY }),
  });
}

/* ---------------------------------------------------------------------------- edit visit -- */

/**
 * Corrects a visit or extends a stay (`PATCH /visits/:id`, `visit.edit`).
 *
 * @sideeffect Refreshes every visit query (detail, inside now, log, mine), the dashboard counters
 *   (overstay) and the audit timeline.
 */
export function useEditVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: EditVisit }) =>
      apiRequest<VisitDetail>(`/visits/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['visits'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

/* --------------------------------------------------------------------------- audit export -- */

/** What the export asks the server for (the web side of `AuditExportQuerySchema`). */
export interface AuditExportRequest {
  /** First day, `YYYY-MM-DD`. */
  from: string;
  /** Last day, `YYYY-MM-DD`. */
  to: string;
  /** `csv` or `xlsx`. */
  format: 'csv' | 'xlsx';
  category?: string;
  action?: string;
  q?: string;
  /** Only records made by this user (ADR-037). */
  actorId?: string;
}

/**
 * Downloads the audit export and hands it to the browser as a file, named as the server says
 * (`Content-Disposition`).
 *
 * @param request - Date range, filters and format.
 * @returns The file name that was offered to the browser.
 * @throws ApiRequestError `INVALID_RANGE` (400) or `EXPORT_TOO_LARGE` (413).
 * @sideeffect The server records the export (`DATA_ACCESS.AUDIT_EXPORTED`).
 */
export async function downloadAuditExport(request: AuditExportRequest): Promise<string> {
  let header: string | null = null;
  const blob = await apiRequest<Blob>(
    `/audit/export${qs({
      from: request.from,
      to: request.to,
      category: request.category,
      action: request.action,
      q: request.q,
      actorId: request.actorId,
      format: request.format,
    })}`,
    { responseType: 'blob', onHeaders: (h) => (header = h.get('Content-Disposition')) },
  );
  const name = contentDispositionFilename(
    header,
    `audit-${request.from}-to-${request.to}.${request.format}`,
  );
  saveBlob(blob, name);
  return name;
}

/** Refreshes the audit log (used after an export, which is recorded there). */
export function useRefreshAuditLog() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ['audit'] });
}
