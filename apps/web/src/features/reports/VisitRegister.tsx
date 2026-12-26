/**
 * @file features/reports/VisitRegister.tsx
 * @module web/features/reports
 *
 * The visitor list under the charts: every column of the Excel file, page by page from the server,
 * a table with the visitor's name fixed on the left on wide screens and one card per visit on a
 * phone. A row or card opens the visit details (click or Enter) for users with `visit.view`.
 * Times are shown in the report's time zone. The "Site" column appears only with more than one
 * site, "Met host" only while `visit.hostConfirmsMeeting` is on. Mobiles come from the server
 * already masked unless the user has `visitor.mobile_view`; only a full number is a call link.
 * Governing permission: report.view (the list), visit.view (details).
 */
import type { ColumnsType } from 'antd/es/table';
import { Flex, Typography } from 'antd';
import type { ReportRegisterPage, ReportRegisterRow } from '@entrygate/shared';
import { ResponsiveList } from '@/components/ResponsiveList';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorMobile } from '@/components/VisitorMobile';
import { useConfig } from '@/config/appConfig';
import { useSnapshot } from '@/config/snapshotStore';
import { useLabels } from '@/i18n/labels';
import { PAGE_SIZES } from './reportModel';
import { reportDate, reportOut, reportTime } from './reportFormat';

/** Props of {@link VisitRegister}. */
export interface VisitRegisterProps {
  data: ReportRegisterPage | undefined;
  page: number;
  pageSize: number;
  /** A request is running (the previous rows stay on screen). */
  loading: boolean;
  /** Set when the list could not be loaded and there is nothing to show. */
  error: unknown;
  onRetry: () => void;
  onPage: (page: number, pageSize: number) => void;
  /** Opens a visit; absent when the user may not see visit details. */
  onOpen?: (visitId: string) => void;
  /** More than one site: show which one. */
  showSite: boolean;
  /** Some filter or search is active (changes the empty message and offers to clear). */
  filtered: boolean;
  onClear: () => void;
}

/** A full number (digits only) can be called; a masked one is only text. */
const mobileFields = (mobile: string) =>
  /^\+?\d+$/.test(mobile) ? { mobile, mobileMasked: mobile } : { mobileMasked: mobile };

/** The paged visitor list. */
export function VisitRegister({
  data,
  page,
  pageSize,
  loading,
  error,
  onRetry,
  onPage,
  onOpen,
  showSite,
  filtered,
  onClear,
}: VisitRegisterProps) {
  const t = useLabels();
  const { timeFormat } = useConfig();
  const showMetHost = useSnapshot()?.values['visit.hostConfirmsMeeting'] !== false;
  const zone = data?.timezone ?? 'Asia/Kolkata';

  const date = (row: ReportRegisterRow) => reportDate(row.checkInAt, zone);
  const inTime = (row: ReportRegisterRow) => reportTime(row.checkInAt, zone, timeFormat);
  const outTime = (row: ReportRegisterRow) =>
    row.checkOutAt ? reportOut(row.checkInAt, row.checkOutAt, zone, timeFormat) : '—';
  const metTime = (row: ReportRegisterRow) =>
    row.hostMetAt ? reportTime(row.hostMetAt, zone, timeFormat) : t('reports.notMet');
  const mobile = (row: ReportRegisterRow) =>
    row.mobile ? <VisitorMobile visitor={mobileFields(row.mobile)} /> : '—';

  const columns: ColumnsType<ReportRegisterRow> = [
    {
      title: t('reports.col.visitor'),
      key: 'visitor',
      fixed: 'left',
      width: 180,
      render: (_, r) => <Typography.Text strong>{r.visitorName}</Typography.Text>,
    },
    { title: t('reports.col.badge'), key: 'badge', width: 150, render: (_, r) => r.badgeNo ?? '—' },
    { title: t('reports.col.date'), key: 'date', width: 120, render: (_, r) => date(r) },
    { title: t('reports.col.in'), key: 'in', width: 90, render: (_, r) => inTime(r) },
    { title: t('reports.col.out'), key: 'out', width: 120, render: (_, r) => outTime(r) },
    {
      title: t('reports.col.minutes'),
      key: 'minutes',
      width: 90,
      align: 'right',
      render: (_, r) => r.minutes ?? '—',
    },
    { title: t('reports.col.mobile'), key: 'mobile', width: 130, render: (_, r) => mobile(r) },
    {
      title: t('reports.col.type'),
      key: 'type',
      width: 180,
      render: (_, r) => <TypeTag type={{ name: r.typeName, color: r.typeColor }} />,
    },
    { title: t('reports.col.host'), key: 'host', width: 150, render: (_, r) => r.hostName },
    {
      title: t('reports.col.department'),
      key: 'department',
      width: 150,
      render: (_, r) => r.department ?? '—',
    },
    { title: t('reports.col.purpose'), key: 'purpose', width: 200, render: (_, r) => r.purpose },
    {
      title: t('reports.col.status'),
      key: 'status',
      width: 110,
      render: (_, r) => <StatusTag status={r.status} />,
    },
    ...(showSite
      ? [
          {
            title: t('reports.col.site'),
            key: 'site',
            width: 150,
            render: (_: unknown, r: ReportRegisterRow) => r.siteName,
          },
        ]
      : []),
    {
      title: t('reports.col.gateIn'),
      key: 'gateIn',
      width: 130,
      render: (_, r) => r.gateIn ?? '—',
    },
    {
      title: t('reports.col.gateOut'),
      key: 'gateOut',
      width: 130,
      render: (_, r) => r.gateOut ?? '—',
    },
    ...(showMetHost
      ? [
          {
            title: t('reports.col.metHost'),
            key: 'metHost',
            width: 130,
            render: (_: unknown, r: ReportRegisterRow) => metTime(r),
          },
        ]
      : []),
  ];

  const line = (label: string, value: React.ReactNode) => (
    <Flex gap={8} justify="space-between">
      <Typography.Text type="secondary">{label}</Typography.Text>
      <span style={{ textAlign: 'right', overflowWrap: 'anywhere', minWidth: 0 }}>{value}</span>
    </Flex>
  );

  const card = (r: ReportRegisterRow) => (
    <Flex vertical gap={4}>
      <Flex justify="space-between" align="flex-start" gap={8}>
        <Typography.Text strong style={{ fontSize: 16, overflowWrap: 'anywhere', minWidth: 0 }}>
          {r.visitorName}
        </Typography.Text>
        <StatusTag status={r.status} />
      </Flex>
      <Flex gap={4} wrap align="center">
        <TypeTag type={{ name: r.typeName, color: r.typeColor }} />
        {r.badgeNo && <Typography.Text type="secondary">{r.badgeNo}</Typography.Text>}
      </Flex>
      {line(t('reports.col.date'), date(r))}
      {line(`${t('reports.col.in')} / ${t('reports.col.out')}`, `${inTime(r)} / ${outTime(r)}`)}
      {r.minutes !== null && line(t('reports.col.minutes'), r.minutes)}
      {line(t('reports.col.mobile'), mobile(r))}
      {line(t('reports.col.host'), r.department ? `${r.hostName} · ${r.department}` : r.hostName)}
      {line(t('reports.col.purpose'), r.purpose)}
      {showSite && line(t('reports.col.site'), r.siteName)}
      {r.gateIn && line(t('reports.col.gateIn'), r.gateIn)}
      {r.gateOut && line(t('reports.col.gateOut'), r.gateOut)}
      {showMetHost && line(t('reports.col.metHost'), metTime(r))}
    </Flex>
  );

  return (
    <ResponsiveList<ReportRegisterRow>
      framed
      rows={data?.items}
      columns={columns}
      renderCard={card}
      loading={loading}
      error={error}
      onRetry={onRetry}
      emptyText={t(filtered ? 'reports.noMatch' : 'reports.noVisits')}
      emptyAction={filtered ? { label: t('reports.clearFilters'), onClick: onClear } : undefined}
      onRowClick={onOpen ? (r) => onOpen(r.id) : undefined}
      rowLabel={(r) => t('reports.openVisit', { name: r.visitorName })}
      scrollX={columns.reduce((sum, c) => sum + Number(c.width ?? 120), 0)}
      paging={
        data && data.total > 0
          ? {
              page,
              pageSize,
              total: data.total,
              sizes: PAGE_SIZES,
              onChange: onPage,
              summary: (from, to, total) => t('reports.pager', { from, to, total }),
            }
          : undefined
      }
    />
  );
}
