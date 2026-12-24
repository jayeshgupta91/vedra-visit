/**
 * @file features/visit/MyVisitsFilter.tsx
 * @module web/features/visit
 *
 * The heading of the host's visitor list with its two tools (ADR-062): a search icon that opens a
 * name / number box, and a filter icon that opens date and status. An icon is filled while its tool
 * limits the list, so a short list is never a mystery when the panel is closed. The server filters,
 * so all records are searched, not only those already scrolled to.
 */
import { useState } from 'react';
import { Button, Card, Flex, Input, Typography } from 'antd';
import { FilterOutlined, SearchOutlined } from '@ant-design/icons';
import type { MyVisitFilters } from '@/api/visits';
import { ChoiceFilter } from '@/components/ChoiceFilter';
import { SectionTitle } from '@/components/PageHeader';
import { useLabels } from '@/i18n/labels';
import { daysAgoIso, todayIso } from '@/lib/format';

/** Statuses a host can filter on (visits that reached the gate). */
const STATUSES = ['CHECKED_IN', 'CHECKED_OUT', 'REJECTED', 'BLOCKED', 'EXPIRED'] as const;
/** Quick date ranges; CUSTOM shows the two date inputs. */
type Period = 'ALL' | 'TODAY' | '7' | '30' | 'CUSTOM';

/** Props of {@link MyVisitsFilter}. */
export interface MyVisitsFilterProps {
  /** Section heading. */
  title: string;
  /** Current search and filters. */
  value: MyVisitFilters;
  onChange: (next: MyVisitFilters) => void;
}

/** Heading, search and filter of the host's visitors. */
export function MyVisitsFilter({ title, value, onChange }: MyVisitsFilterProps) {
  const t = useLabels();
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const filtering = Boolean(value.status || value.from || value.to);

  const today = todayIso();
  // Read back from the dates, so "Clear" anywhere also resets this choice.
  const period: Period = custom
    ? 'CUSTOM'
    : !value.from
      ? 'ALL'
      : value.from === today
        ? 'TODAY'
        : value.from === daysAgoIso(6)
          ? '7'
          : '30';
  const choosePeriod = (next: Period) => {
    setCustom(next === 'CUSTOM');
    // "Choose dates" starts from the range that was shown.
    if (next === 'CUSTOM') return;
    const from = { ALL: undefined, TODAY: today, '7': daysAgoIso(6), '30': daysAgoIso(29) }[next];
    onChange({ ...value, from, to: from ? today : undefined });
  };

  return (
    <Flex vertical gap={12}>
      <Flex justify="space-between" align="center" gap={8}>
        <SectionTitle>{title}</SectionTitle>
        <Flex gap={8}>
          <Button
            size="large"
            type={value.q ? 'primary' : 'default'}
            icon={<SearchOutlined />}
            aria-label={t('host.mine.search')}
            aria-expanded={searchOpen}
            onClick={() => {
              // Closing the box also ends the search: a hidden text must not limit the list.
              if (searchOpen && value.q) onChange({ ...value, q: undefined });
              setSearchOpen(!searchOpen);
            }}
          />
          <Button
            size="large"
            type={filtering ? 'primary' : 'default'}
            icon={<FilterOutlined />}
            aria-label={t('host.mine.filter')}
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen(!filterOpen)}
          />
        </Flex>
      </Flex>
      {searchOpen && (
        <Input
          size="large"
          autoFocus
          allowClear
          maxLength={100}
          prefix={<SearchOutlined />}
          placeholder={t('host.mine.search')}
          aria-label={t('host.mine.search')}
          value={value.q ?? ''}
          onChange={(e) => onChange({ ...value, q: e.target.value || undefined })}
        />
      )}
      {filterOpen && (
        <Card styles={{ body: { padding: 16 } }}>
          <Flex vertical gap={12}>
            <Typography.Text strong>{t('host.mine.date')}</Typography.Text>
            <ChoiceFilter
              label={t('host.mine.date')}
              value={period}
              onChange={(v) => choosePeriod(v as Period)}
              options={[
                { value: 'ALL', label: t('host.mine.anyDate') },
                { value: 'TODAY', label: t('host.mine.today') },
                { value: '7', label: t('reports.range.7') },
                { value: '30', label: t('reports.range.30') },
                { value: 'CUSTOM', label: t('host.mine.chooseDates') },
              ]}
            />
            {custom && (
              // Side by side only where two date inputs fit; stacked on a phone.
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 165px), 1fr))',
                  gap: 12,
                }}
              >
                <label>
                  {t('reports.from')}
                  <Input
                    type="date"
                    size="large"
                    max={value.to ?? today}
                    value={value.from ?? ''}
                    onChange={(e) => onChange({ ...value, from: e.target.value || undefined })}
                  />
                </label>
                <label>
                  {t('reports.to')}
                  <Input
                    type="date"
                    size="large"
                    min={value.from}
                    max={today}
                    value={value.to ?? ''}
                    onChange={(e) => onChange({ ...value, to: e.target.value || undefined })}
                  />
                </label>
              </div>
            )}
            <Typography.Text strong>{t('log.col.status')}</Typography.Text>
            <ChoiceFilter
              label={t('log.col.status')}
              value={value.status ?? 'ALL'}
              onChange={(v) => onChange({ ...value, status: v === 'ALL' ? undefined : v })}
              options={[
                { value: 'ALL', label: t('log.status.all') },
                ...STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })),
              ]}
            />
            {(filtering || custom) && (
              <Button
                size="large"
                onClick={() => {
                  setCustom(false);
                  onChange({ q: value.q });
                }}
              >
                {t('host.mine.clear')}
              </Button>
            )}
          </Flex>
        </Card>
      )}
    </Flex>
  );
}
