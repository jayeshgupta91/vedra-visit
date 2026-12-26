/**
 * @file features/reports/ActiveFilters.tsx
 * @module web/features/reports
 *
 * The filters in use on the Reports page, each as a button that removes it, so it is always clear
 * why the list is short (also after a click on a chart). The hand-picked period is shown too.
 * Props: `view`, `search`, the filter choices (for names) and the remove callbacks.
 * Governing permission: report.view.
 */
import { Button, Flex } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import type { ReportFilterOptions } from '@entrygate/shared';
import { useReportHost } from '@/api/reports';
import { useLabels } from '@/i18n/labels';
import { formatDate } from '@/lib/format';
import { DEFAULT_RANGE, quickDates, type ReportFilters, type ReportView } from './reportModel';

/** Props of {@link ActiveFilters}. */
export interface ActiveFiltersProps {
  view: ReportView;
  search: string;
  options: ReportFilterOptions | undefined;
  onSearch: (text: string) => void;
  onView: (view: ReportView) => void;
}

/** Removable marks of the active filters; renders nothing when there are none. */
export function ActiveFilters({ view, search, options, onSearch, onView }: ActiveFiltersProps) {
  const t = useLabels();
  const host = useReportHost(view.hostEmployeeId);
  const unknown = t('reports.unknownChoice');
  const chips: { key: string; text: string; remove: () => void }[] = [];
  const filter = (key: keyof ReportFilters, name: string, value: string | undefined) => {
    if (!view[key]) return;
    chips.push({
      key,
      text: t('reports.chip', { name, value: value ?? unknown }),
      remove: () => onView({ ...view, [key]: undefined }),
    });
  };

  if (view.range === 'custom') {
    chips.push({
      key: 'dates',
      text:
        view.from === view.to
          ? t('reports.chip', { name: t('reports.col.date'), value: formatDate(view.from || null) })
          : t('reports.chip.dates', {
              from: formatDate(view.from || null),
              to: formatDate(view.to || null),
            }),
      remove: () => onView({ ...view, range: DEFAULT_RANGE, ...quickDates(DEFAULT_RANGE) }),
    });
  }
  if (search.trim() !== '') {
    chips.push({
      key: 'search',
      text: t('reports.chip', { name: t('reports.chip.search'), value: search.trim() }),
      remove: () => onSearch(''),
    });
  }
  filter(
    'siteId',
    t('reports.filter.site'),
    options?.sites.find((s) => s.id === view.siteId)?.name,
  );
  filter(
    'visitorTypeCode',
    t('reports.filter.type'),
    options?.types.find((x) => x.code === view.visitorTypeCode)?.name,
  );
  filter('hostEmployeeId', t('reports.filter.host'), host.data?.name);
  filter('department', t('reports.filter.department'), view.department);
  filter(
    'status',
    t('reports.filter.status'),
    view.status ? t(`status.${view.status}`) : undefined,
  );

  if (chips.length === 0) return null;
  return (
    <Flex
      gap={8}
      wrap
      role="group"
      aria-label={t('reports.activeFilters')}
      style={{ marginBottom: 16 }}
    >
      {chips.map((chip) => (
        <Button
          key={chip.key}
          shape="round"
          icon={<CloseOutlined aria-hidden />}
          iconPlacement="end"
          aria-label={t('reports.removeFilter', { name: chip.text })}
          onClick={chip.remove}
          style={{ maxWidth: '100%', height: 'auto', minHeight: 36, whiteSpace: 'normal' }}
        >
          {chip.text}
        </Button>
      ))}
    </Flex>
  );
}
