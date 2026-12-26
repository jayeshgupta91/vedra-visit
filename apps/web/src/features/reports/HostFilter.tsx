/**
 * @file features/reports/HostFilter.tsx
 * @module web/features/reports
 *
 * The "Host" filter of the Reports page: a select that searches the server as you type
 * (`GET /reports/hosts`, inactive hosts included because reports look back). It shows a host chosen
 * by a link or a saved report by name. Props: `value` (employee id), `onChange(id | undefined)`.
 * Governing permission: report.view.
 */
import { useState } from 'react';
import { Select } from 'antd';
import { useReportHost, useReportHosts } from '@/api/reports';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

/** Props of {@link HostFilter}. */
export interface HostFilterProps {
  value: string | undefined;
  onChange: (hostEmployeeId: string | undefined) => void;
}

/** Host search select. */
export function HostFilter({ value, onChange }: HostFilterProps) {
  const t = useLabels();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search.trim(), 250);
  const hosts = useReportHosts(debounced, open);
  const chosen = useReportHost(value);

  const items = [...(hosts.data?.items ?? [])];
  if (chosen.data && !items.some((h) => h.id === chosen.data?.id)) items.unshift(chosen.data);
  const options = items.map((h) => ({
    value: h.id,
    label: h.department ? `${h.name} · ${h.department}` : h.name,
  }));
  if (value && !options.some((o) => o.value === value)) {
    options.unshift({ value, label: t('reports.unknownChoice') });
  }

  return (
    <Select
      size="large"
      style={{ width: 220 }}
      showSearch={{ filterOption: false, onSearch: setSearch, searchValue: search }}
      allowClear
      aria-label={t('reports.filter.host')}
      placeholder={t('reports.filter.allHosts')}
      value={value}
      onOpenChange={setOpen}
      onChange={(id?: string) => {
        onChange(id);
        setSearch('');
      }}
      loading={hosts.isFetching}
      notFoundContent={
        hosts.isError
          ? t(errorLabelKey(hosts.error))
          : hosts.isFetching
            ? null
            : t('reports.filter.noHost')
      }
      options={options}
    />
  );
}
