/**
 * @file features/invites/EmployeePicker.tsx
 * @module web/features/invites
 *
 * A type-to-search employee select (`GET /employees?search=`), used where an admin picks a host:
 * "invite on behalf of a host" and the staff-user drawer's "Also a host". It shows the chosen
 * person by name even before the search list contains them, and can be cleared when `allowClear`.
 * Props: `value` (employee id or null), `selectedLabel` (name to show for the current value),
 * `onChange(employee | null)`. Governing permission: the API requires `visit.checkin` for the
 * employee search; this component only renders what it is given.
 */
import { useEffect, useState } from 'react';
import { Select } from 'antd';
import type { EmployeeSummary } from '@entrygate/shared';
import { useEmployees } from '@/api/visits';
import { useLabels } from '@/i18n/labels';

/** Props of {@link EmployeePicker}. */
export interface EmployeePickerProps {
  /** Selected employee id, or null / undefined for none. */
  value: string | null | undefined;
  /** Name (and code) to show for `value` before the search results contain that person. */
  selectedLabel?: string;
  /** Called with the picked employee, or null when cleared. */
  onChange: (employee: EmployeeSummary | null) => void;
  /** Placeholder text (already translated). */
  placeholder: string;
  /** Accessible name of the field. */
  ariaLabel: string;
  /** Show the clear button. */
  allowClear?: boolean;
  /** Mark the field as invalid (red border). */
  invalid?: boolean;
  /** Disable the field. */
  disabled?: boolean;
}

/** Employee search select. */
export function EmployeePicker({
  value,
  selectedLabel,
  onChange,
  placeholder,
  ariaLabel,
  allowClear,
  invalid,
  disabled,
}: EmployeePickerProps) {
  const t = useLabels();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(id);
  }, [search]);
  const employees = useEmployees(debounced);
  const list = employees.data ?? [];

  return (
    <Select<{ value: string; label: string } | undefined>
      size="large"
      showSearch={{ filterOption: false, onSearch: setSearch, searchValue: search }}
      labelInValue
      allowClear={allowClear}
      disabled={disabled}
      status={invalid ? 'error' : undefined}
      aria-label={ariaLabel}
      placeholder={placeholder}
      style={{ width: '100%' }}
      value={
        value
          ? { value, label: selectedLabel ?? list.find((e) => e.id === value)?.name ?? value }
          : undefined
      }
      loading={employees.isFetching}
      notFoundContent={employees.isFetching ? null : t('inv.form.host.none')}
      options={list.map((e) => ({
        value: e.id,
        label: e.department ? `${e.name} (${e.code}) · ${e.department}` : `${e.name} (${e.code})`,
      }))}
      onChange={(picked) => {
        const employee = picked ? (list.find((e) => e.id === picked.value) ?? null) : null;
        onChange(employee);
        setSearch('');
      }}
    />
  );
}
