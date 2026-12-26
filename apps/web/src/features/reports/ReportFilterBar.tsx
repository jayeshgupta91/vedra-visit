/**
 * @file features/reports/ReportFilterBar.tsx
 * @module web/features/reports
 *
 * The filters of the Reports page: period (quick ranges and two dates), search, site (only when
 * the caller has more than one), visitor type, host, department, status and "Clear filters". On a
 * phone the search and the period stay visible and the rest opens with a "Filters" button.
 * Props: the current `view` and `search`, and the change callbacks. The choices come from
 * `GET /reports/filter-options` (the caller's sites only). Governing permission: report.view.
 */
import { useState } from 'react';
import { Button, Input, Segmented, Select } from 'antd';
import { ClearOutlined, SearchOutlined } from '@ant-design/icons';
import { REPORT_STATUSES, type ReportFilterOptions } from '@entrygate/shared';
import { FilterBar } from '@/components/PageHeader';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { HostFilter } from './HostFilter';
import {
  FILTER_KEYS,
  quickDates,
  QUICK_RANGES,
  SEARCH_MAX,
  type ReportFilters,
  type ReportView,
} from './reportModel';

/** Props of {@link ReportFilterBar}. */
export interface ReportFilterBarProps {
  view: ReportView;
  search: string;
  /** Choices of the lists; undefined while loading. */
  options: ReportFilterOptions | undefined;
  onSearch: (text: string) => void;
  /** New dates or filters. `replace` = no separate Back step (typing a date). */
  onView: (view: ReportView, replace?: boolean) => void;
  /** Removes the search and every filter; the period stays. */
  onClear: () => void;
}

/** Period and filters of the report. */
export function ReportFilterBar({
  view,
  search,
  options,
  onSearch,
  onView,
  onClear,
}: ReportFilterBarProps) {
  const t = useLabels();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const active = FILTER_KEYS.filter((key) => view[key]).length;
  const showFilters = !mobile || open;

  const rangeOptions = (['7', '30', '90', 'custom'] as const).map((value) => ({
    value,
    label: t(`reports.range.${value}` as LabelKey),
  }));

  const pickRange = (value: string) =>
    onView(
      value in QUICK_RANGES
        ? { ...view, range: value, ...quickDates(value as keyof typeof QUICK_RANGES) }
        : { ...view, range: 'custom' },
    );

  const set = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) =>
    onView({ ...view, [key]: value });

  return (
    <FilterBar>
      <Input
        size="large"
        allowClear
        type="search"
        style={{ width: 280 }}
        prefix={<SearchOutlined aria-hidden />}
        aria-label={t('reports.search')}
        placeholder={t('reports.search')}
        maxLength={SEARCH_MAX}
        value={search}
        onChange={(e) => onSearch(e.target.value)}
      />
      {/* Four labelled segments do not fit a phone: a Select with the same options does. */}
      {mobile ? (
        <Select
          size="large"
          className="eg-full"
          aria-label={t('reports.period')}
          value={view.range}
          onChange={pickRange}
          options={rangeOptions}
        />
      ) : (
        <Segmented
          value={view.range}
          onChange={(v) => pickRange(String(v))}
          options={rangeOptions}
        />
      )}
      <Input
        type="date"
        size="large"
        className="eg-half"
        style={{ width: 160 }}
        aria-label={t('reports.from')}
        value={view.from}
        max={view.to}
        onChange={(e) => onView({ ...view, range: 'custom', from: e.target.value }, true)}
      />
      <Input
        type="date"
        size="large"
        className="eg-half"
        style={{ width: 160 }}
        aria-label={t('reports.to')}
        value={view.to}
        min={view.from}
        onChange={(e) => onView({ ...view, range: 'custom', to: e.target.value }, true)}
      />
      {mobile && (
        <Button
          size="large"
          className="eg-full"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {active > 0 ? t('reports.filtersCount', { count: active }) : t('reports.filters')}
        </Button>
      )}
      {showFilters && (
        <>
          {((options?.sites.length ?? 0) > 1 || view.siteId) && (
            <Select
              size="large"
              style={{ width: 200 }}
              allowClear
              aria-label={t('reports.filter.site')}
              placeholder={t('reports.filter.allSites')}
              value={view.siteId}
              onChange={(id?: string) => set('siteId', id)}
              options={options?.sites.map((s) => ({ value: s.id, label: s.name }))}
            />
          )}
          <Select
            size="large"
            style={{ width: 200 }}
            allowClear
            aria-label={t('reports.filter.type')}
            placeholder={t('reports.filter.allTypes')}
            value={view.visitorTypeCode}
            onChange={(code?: string) => set('visitorTypeCode', code)}
            options={options?.types.map((x) => ({ value: x.code, label: x.name }))}
          />
          <HostFilter value={view.hostEmployeeId} onChange={(id) => set('hostEmployeeId', id)} />
          {((options?.departments.length ?? 0) > 0 || view.department) && (
            <Select
              size="large"
              style={{ width: 200 }}
              allowClear
              showSearch={{ optionFilterProp: 'label' }}
              aria-label={t('reports.filter.department')}
              placeholder={t('reports.filter.allDepartments')}
              value={view.department}
              onChange={(name?: string) => set('department', name)}
              options={options?.departments.map((d) => ({ value: d, label: d }))}
            />
          )}
          <Select
            size="large"
            style={{ width: 160 }}
            allowClear
            aria-label={t('reports.filter.status')}
            placeholder={t('reports.filter.anyStatus')}
            value={view.status}
            onChange={(status?: ReportFilters['status']) => set('status', status)}
            options={REPORT_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
          />
        </>
      )}
      {(active > 0 || search !== '') && (
        <Button size="large" icon={<ClearOutlined />} onClick={onClear}>
          {t('reports.clearFilters')}
        </Button>
      )}
    </FilterBar>
  );
}
