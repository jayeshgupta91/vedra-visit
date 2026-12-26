/**
 * @file features/reports/useReportUrlState.ts
 * @module web/features/reports
 *
 * The Reports page's dates, filters and page number, kept in the address bar: refresh, Back and a
 * shared link show the same list. The search text is not here (see `reportModel.ts`).
 */
import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import {
  readReportParams,
  writeReportParams,
  type ReportUrlState,
  type ReportView,
} from './reportModel';

/** What changes, and whether it gets its own Back step. */
export interface ReportUpdate {
  view?: ReportView;
  page?: number;
  pageSize?: number;
  /** Replace the current history entry (typing a date) instead of adding one. */
  replace?: boolean;
}

/**
 * Reads and writes the URL state. A change of dates, filters or page size starts again at page 1
 * unless a page is given.
 */
export function useReportUrlState(): ReportUrlState & { update: (next: ReportUpdate) => void } {
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => readReportParams(params), [params]);
  const update = ({ view, page, pageSize, replace }: ReportUpdate) => {
    const restart = view !== undefined || pageSize !== undefined;
    const next = writeReportParams({
      view: view ?? state.view,
      page: page ?? (restart ? 1 : state.page),
      pageSize: pageSize ?? state.pageSize,
    });
    if (next.toString() !== params.toString()) setParams(next, { replace: replace ?? false });
  };
  return { ...state, update };
}
