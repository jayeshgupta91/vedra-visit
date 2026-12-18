/**
 * @file features/admin7/PushReadinessPanel.tsx
 * @module web/features/admin7
 *
 * "Push readiness" part of the Notifications tab (SYSTEM_DESIGN §6.3 "Push ready"): which hosts
 * and approvers can actually receive an approval request on their phone: number of registered
 * devices, last successful delivery, and a Ready / Not ready tag (text, not colour only). A summary
 * line counts them and a search box filters by name. It reads people, so the API needs
 * `user.manage` or `org.manage`; without it the plain-language "no access" error is shown.
 * Data: `GET /admin/push/readiness`.
 */
import { useMemo, useState } from 'react';
import { Alert, Flex, Input, Tag, Typography } from 'antd';
import type { PushReadiness } from '@entrygate/shared';
import { usePushReadiness } from '@/api/admin7';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';

/** The push readiness panel. */
export function PushReadinessPanel() {
  const t = useLabels();
  const query = usePushReadiness();
  const [search, setSearch] = useState('');
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (query.data ?? []).filter(
      (r) => !q || `${r.name} ${r.employeeCode ?? ''} ${r.roleCode}`.toLowerCase().includes(q),
    );
  }, [query.data, search]);
  const readyCount = (query.data ?? []).filter((r) => r.ready).length;
  const total = query.data?.length ?? 0;

  const readyTag = (r: PushReadiness) =>
    r.ready ? (
      <Tag color="green">{t('a7.push.ready')}</Tag>
    ) : (
      <Tag color="orange">{r.devices === 0 ? t('a7.push.noDevice') : t('a7.push.failing')}</Tag>
    );

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('a7.push.intro')}</Typography.Paragraph>
      {query.data && total > 0 && (
        <Alert
          style={{ marginBottom: 12 }}
          type={readyCount === total ? 'success' : 'info'}
          showIcon
          title={t('a7.push.summary', { ready: readyCount, total })}
          description={readyCount < total ? t('a7.push.summaryHelp') : undefined}
        />
      )}
      <Flex style={{ marginBottom: 12 }}>
        <Input.Search
          allowClear
          style={{ maxWidth: 340 }}
          aria-label={t('a7.push.search')}
          placeholder={t('a7.push.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Flex>
      <ResponsiveList<PushReadiness & { id: string }>
        rows={query.isLoading ? undefined : rows.map((r) => ({ ...r, id: r.userId }))}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('a7.push.empty')}
        emptyHint={t('a7.push.emptyHint')}
        scrollX={720}
        pageSize={20}
        columns={[
          {
            title: t('a7.push.person'),
            render: (_, r) => (
              <Flex vertical>
                <strong>{r.name}</strong>
                <Typography.Text type="secondary">
                  {[r.employeeCode, r.roleCode].filter(Boolean).join(' · ')}
                </Typography.Text>
              </Flex>
            ),
          },
          { title: t('a7.push.devices'), width: 100, render: (_, r) => r.devices },
          {
            title: t('a7.push.lastOk'),
            width: 190,
            render: (_, r) => (r.lastOkAt ? formatDateTime(r.lastOkAt) : t('a7.push.never')),
          },
          { title: t('a7.col.status'), width: 170, render: (_, r) => readyTag(r) },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={4}>
            <Flex justify="space-between" align="center" gap={8}>
              <strong>{r.name}</strong>
              {readyTag(r)}
            </Flex>
            <Typography.Text type="secondary">
              {[r.employeeCode, r.roleCode].filter(Boolean).join(' · ')}
            </Typography.Text>
            <span>
              {t('a7.push.devices')}: {r.devices} · {t('a7.push.lastOk')}:{' '}
              {r.lastOkAt ? formatDateTime(r.lastOkAt) : t('a7.push.never')}
            </span>
          </Flex>
        )}
      />
    </div>
  );
}
