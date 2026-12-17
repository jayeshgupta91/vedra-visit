/**
 * @file pages/guard/TodayLogPage.tsx
 * @module web/pages/guard
 *
 * Today's log: a table of every visit of today with a status filter and a search box (name,
 * mobile or badge number), newest first, max 200 rows (server side). Tapping a row opens the
 * visit details (and the audit timeline for users with audit.view).
 * Governing permission: visit.view (route).
 */
import { useEffect, useState } from 'react';
import { Alert, Flex, Input, Segmented, Table, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { VISIT_STATUSES, type VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useVisitList } from '@/api/visits';
import { StatusTag, TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import { useLabels } from '@/i18n/labels';
import { formatTime, todayIso } from '@/lib/format';

/** Today's log page. */
export default function TodayLogPage() {
  const t = useLabels();
  const [status, setStatus] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const today = todayIso();

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const query = useVisitList({
    from: today,
    to: today,
    status: status === 'ALL' ? undefined : status,
    q,
  });
  const shownStatuses = ['ALL', 'PENDING_APPROVAL', 'CHECKED_IN', 'CHECKED_OUT', 'REJECTED'].filter(
    (s) => s === 'ALL' || (VISIT_STATUSES as readonly string[]).includes(s),
  );

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto' }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('log.title')}
      </Typography.Title>
      <Flex gap={12} wrap style={{ marginBottom: 16 }} align="center">
        <Segmented
          size="large"
          value={status}
          onChange={(v) => setStatus(String(v))}
          options={shownStatuses.map((s) => ({
            value: s,
            label: s === 'ALL' ? t('log.status.all') : t(`status.${s}` as 'status.CHECKED_IN'),
          }))}
        />
        <Input
          size="large"
          allowClear
          prefix={<SearchOutlined />}
          placeholder={t('log.search')}
          aria-label={t('log.search')}
          style={{ maxWidth: 320 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Flex>
      {query.isError && (
        <Alert
          type="error"
          showIcon
          title={t(errorLabelKey(query.error))}
          style={{ marginBottom: 12 }}
        />
      )}
      <Table<VisitSummary>
        rowKey="id"
        loading={query.isLoading}
        dataSource={query.data ?? []}
        pagination={{ pageSize: 25, hideOnSinglePage: true }}
        scroll={{ x: 760 }}
        locale={{ emptyText: t('log.empty') }}
        onRow={(v) => ({ onClick: () => setOpenId(v.id), style: { cursor: 'pointer' } })}
        columns={[
          {
            title: t('inside.col.visitor'),
            render: (_, v) => (
              <Flex gap={10} align="center">
                <VisitorAvatar fileId={v.visitor.photoFileId} name={v.visitor.fullName} size={40} />
                <Flex vertical>
                  <strong>{v.visitor.fullName}</strong>
                  <Typography.Text type="secondary">{v.visitor.mobileMasked}</Typography.Text>
                </Flex>
              </Flex>
            ),
          },
          { title: t('inside.col.type'), render: (_, v) => <TypeTag type={v.visitorType} /> },
          { title: t('inside.col.host'), render: (_, v) => v.host.name },
          { title: t('log.col.in'), render: (_, v) => formatTime(v.checkInAt) },
          { title: t('log.col.out'), render: (_, v) => formatTime(v.checkOutAt) },
          { title: t('detail.badge'), dataIndex: 'badgeNo' },
          {
            title: t('log.col.status'),
            render: (_, v) => <StatusTag status={v.status} overstay={v.overstay} />,
          },
        ]}
      />
      <VisitDetailDrawer visitId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
