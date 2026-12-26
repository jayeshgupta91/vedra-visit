/**
 * @file features/reports/ReportsScreen.tsx
 * @module web/features/reports
 *
 * The content of the Reports page: choose a period and filters (search, site, visitor type, host,
 * department, status), see totals and charts, read the visitor register on screen (paged,
 * `VisitRegister`) and download the same visits as Excel. A click on a type, host or day in the
 * charts filters the list. Dates, filters and page are in the URL; the search text is kept in
 * memory only, because it is personal data. Saved reports (own, shared, organisation-wide) apply
 * or keep the dates and filters (`SavedReportsBar`, ADR-037). The server audits every reading and
 * export. Governing permission: report.view (route), report.export (export button), visit.view
 * (opening a visit).
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Skeleton } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { useReportFilterOptions, useReportRegister, useReportSummary } from '@/api/reports';
import { useCan } from '@/auth/authContext';
import { ErrorState } from '@/components/ErrorState';
import { PageHeader, SectionTitle } from '@/components/PageHeader';
import { SavedReportsBar } from '@/features/admin7/SavedReportsBar';
import { ActiveFilters } from './ActiveFilters';
import { ExportButton } from './ExportButton';
import { ReportCharts } from './ReportCharts';
import { ReportFilterBar } from './ReportFilterBar';
import {
  dateProblem,
  FILTER_KEYS,
  MAX_EXPORT_ROWS,
  toReportQuery,
  withoutFilters,
  type ReportView,
} from './reportModel';
import { useReportUrlState } from './useReportUrlState';
import { VisitRegister } from './VisitRegister';
import { useLabels } from '@/i18n/labels';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

// Loaded when a visit is first opened: most readers of a report never open one.
const VisitDetailDrawer = lazy(() =>
  import('@/features/visit/VisitDetailDrawer').then((m) => ({ default: m.VisitDetailDrawer })),
);

/** Filters, totals, charts and the visitor list. */
export default function ReportsScreen() {
  const t = useLabels();
  const canOpen = useCan('visit.view');
  const queryClient = useQueryClient();
  const { view, page, pageSize, update } = useReportUrlState();
  const [search, setSearch] = useState('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // The drawer stays mounted after the first visit, so closing it can animate.
  const [drawerUsed, setDrawerUsed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // Clearing the box takes effect at once; typing waits until the person stops.
  const debounced = useDebouncedValue(search.trim());
  const q = search.trim() === '' ? '' : debounced;
  const query = toReportQuery(view, q);
  const problem = dateProblem(view);
  const valid = problem === null;

  const options = useReportFilterOptions();
  const summary = useReportSummary(query, valid);
  const register = useReportRegister(query, page, pageSize, valid);
  const list = valid ? register.data : undefined;
  const filtered = q !== '' || FILTER_KEYS.some((key) => view[key]);

  // A link to a page that no longer exists (fewer visits now) goes to the last one.
  const lastPage = list && !register.isPlaceholderData ? Math.ceil(list.total / pageSize) : 0;
  useEffect(() => {
    if (lastPage > 0 && page > lastPage) update({ page: lastPage, replace: true });
  }, [lastPage, page, update]);

  const onSearch = (text: string) => {
    setSearch(text);
    if (page > 1) update({ page: 1, replace: true });
  };
  const onView = (next: ReportView, replace?: boolean) => update({ view: next, replace });
  const clearFilters = () => {
    setSearch('');
    update({ view: withoutFilters(view) });
  };
  /** A chart click: filter, then bring the list into view (and keyboard focus with it). */
  const pick = (next: ReportView) => {
    onView(next);
    listRef.current?.focus({ preventScroll: true });
    listRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };
  const closeVisit = () => {
    setOpenId(null);
    // The visit may have been edited in the drawer.
    void queryClient.invalidateQueries({ queryKey: ['reports', 'register'] });
    void queryClient.invalidateQueries({ queryKey: ['reports', 'summary'] });
  };

  return (
    <div>
      <PageHeader
        title={t('admin.reports.title')}
        description={t('reports.intro')}
        actions={
          <ExportButton
            query={query}
            total={register.isPlaceholderData ? undefined : list?.total}
            disabled={!valid}
            onError={setExportError}
          />
        }
      />
      <ReportFilterBar
        view={view}
        search={search}
        options={options.data}
        onSearch={onSearch}
        onView={onView}
        onClear={clearFilters}
      />
      <SavedReportsBar
        view={view}
        valid={valid}
        searching={search.trim() !== ''}
        onApply={(saved) => {
          setSearch('');
          update({ view: saved });
        }}
      />
      <ActiveFilters
        view={view}
        search={search}
        options={options.data}
        onSearch={onSearch}
        onView={onView}
      />
      {exportError && (
        <Alert type="error" showIcon title={exportError} style={{ marginBottom: 12 }} />
      )}
      {valid && !register.isPlaceholderData && (list?.total ?? 0) > MAX_EXPORT_ROWS && (
        <Alert
          type="info"
          showIcon
          title={t('reports.exportCapped', { max: MAX_EXPORT_ROWS })}
          style={{ marginBottom: 12 }}
        />
      )}
      {!valid && (
        <Alert
          type="warning"
          showIcon
          title={t(problem === 'tooLong' ? 'reports.rangeTooLong' : 'reports.rangeInvalid')}
        />
      )}
      {valid && summary.isError && (
        <ErrorState
          style={{ marginBottom: 16 }}
          error={summary.error}
          retrying={summary.isFetching}
          onRetry={() => void summary.refetch()}
        />
      )}
      {valid && summary.isLoading && <Skeleton active paragraph={{ rows: 8 }} />}
      {valid && summary.data && <ReportCharts summary={summary.data} view={view} onPick={pick} />}
      {valid && (
        <div ref={listRef} tabIndex={-1} style={{ marginTop: 24, scrollMarginTop: 72 }}>
          <SectionTitle count={list?.total}>{t('reports.visits')}</SectionTitle>
          <div style={{ marginTop: 16 }}>
            {/* A failed reload must not hide behind the older rows (or the empty message). */}
            {register.isError && list && (
              <ErrorState
                style={{ marginBottom: 12 }}
                error={register.error}
                retrying={register.isFetching}
                onRetry={() => void register.refetch()}
              />
            )}
            <VisitRegister
              data={list}
              page={page}
              pageSize={pageSize}
              loading={register.isFetching}
              error={register.error}
              onRetry={() => void register.refetch()}
              onPage={(nextPage, size) =>
                update(size === pageSize ? { page: nextPage } : { pageSize: size })
              }
              onOpen={
                canOpen
                  ? (id) => {
                      setOpenId(id);
                      setDrawerUsed(true);
                    }
                  : undefined
              }
              showSite={(options.data?.sites.length ?? 0) > 1}
              filtered={filtered}
              onClear={clearFilters}
            />
          </div>
        </div>
      )}
      {drawerUsed && (
        <Suspense fallback={null}>
          <VisitDetailDrawer visitId={openId} onClose={closeVisit} />
        </Suspense>
      )}
    </div>
  );
}
