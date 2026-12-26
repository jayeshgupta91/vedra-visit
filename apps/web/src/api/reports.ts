/**
 * @file api/reports.ts
 * @module web/api
 *
 * TanStack Query hooks of the Reports page (contracts/visits.ts `ReportQuery`): the summary, the
 * visitor list, the filter choices, the host search and the Excel file. The summary, the list and
 * the file take the same query, so they always show the same visits. Kept apart from
 * `api/visits.ts`, which the guard screens download: nothing here is in that bundle (CONVENTIONS
 * §7). Saved reports are in `api/admin7.ts`. Governing permissions: report.view (reads),
 * report.export (the file).
 *
 * The answers hold visitor names and mobiles. They live only in the in-memory query cache; the
 * service worker never caches `/api`.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  ReportFilterOptions,
  ReportHosts,
  ReportQuery,
  ReportRegisterPage,
  ReportSummary,
} from '@entrygate/shared';
import { saveBlob } from '@/lib/download';
import { apiRequest } from './client';
import { qs } from './visits';

/** A large register takes longer to build than a normal request may wait. */
const EXPORT_TIMEOUT_MS = 120_000;

/** Totals and chart data. The previous answer stays on screen while new filters load. */
export function useReportSummary(query: ReportQuery, enabled: boolean) {
  return useQuery({
    queryKey: ['reports', 'summary', query],
    queryFn: ({ signal }) => apiRequest<ReportSummary>(`/reports/summary${qs(query)}`, { signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/**
 * One page of the visitor list, newest check-in first. The previous page stays on screen while the
 * next one loads.
 *
 * @sideeffect The server audits the reading (`DATA_ACCESS.REPORT_VIEWED`).
 */
export function useReportRegister(
  query: ReportQuery,
  page: number,
  pageSize: number,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['reports', 'register', query, page, pageSize],
    queryFn: ({ signal }) =>
      apiRequest<ReportRegisterPage>(`/reports/register${qs({ ...query, page, pageSize })}`, {
        signal,
      }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Sites, visitor types and departments offered by the filters (the caller's sites only). */
export function useReportFilterOptions() {
  return useQuery({
    queryKey: ['reports', 'filter-options'],
    queryFn: ({ signal }) => apiRequest<ReportFilterOptions>('/reports/filter-options', { signal }),
    staleTime: 5 * 60_000,
  });
}

/**
 * Hosts matching a part of a name, for the host filter.
 *
 * @param search - Name part (empty = the first 20).
 * @param enabled - Only once the list is opened.
 */
export function useReportHosts(search: string, enabled: boolean) {
  return useQuery({
    queryKey: ['reports', 'hosts', search],
    queryFn: ({ signal }) =>
      apiRequest<ReportHosts>(`/reports/hosts${qs({ q: search })}`, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  });
}

/** The host already chosen (from a link or a saved report), to show the name. */
export function useReportHost(id: string | undefined) {
  return useQuery({
    queryKey: ['reports', 'host', id],
    queryFn: async ({ signal }) =>
      (await apiRequest<ReportHosts>(`/reports/hosts${qs({ id })}`, { signal })).items[0] ?? null,
    staleTime: 5 * 60_000,
    enabled: !!id,
  });
}

/**
 * Downloads the Excel file of the filtered visitor list and hands it to the browser.
 *
 * @param query - The same query the screen shows.
 * @sideeffect The server audits the export (`DATA_ACCESS.REPORT_EXPORTED`).
 */
export async function downloadReportExport(query: ReportQuery): Promise<void> {
  const blob = await apiRequest<Blob>(`/reports/export${qs({ ...query, format: 'xlsx' })}`, {
    responseType: 'blob',
    timeoutMs: EXPORT_TIMEOUT_MS,
  });
  saveBlob(blob, `visitors-${query.from}-to-${query.to}.xlsx`);
}
