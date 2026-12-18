/**
 * @file pages/admin/WatchlistPage.tsx
 * @module web/pages/admin
 *
 * Security supervisor: the Watchlist (ADR-026). People the gate must warn about (ALERT, amber) or
 * refuse (BLOCK, red). A table (cards on small screens) with name, mobile, masked ID number,
 * action, reason, who added it, date and status; search plus action and status filters (server
 * side). "Add to watchlist" opens a drawer; each row has Edit (name, action, reason; identifiers
 * are fixed) and Deactivate / Reactivate (a reason is mandatory, in a dialog). The gate check
 * (lookup and check-in) picks changes up immediately.
 * Governing permission: watchlist.manage (route in app/routes.tsx); data: `GET /watchlist`.
 */
import { useState } from 'react';
import { Button, Flex, Input, Select, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { WatchlistActionType, WatchlistEntry } from '@entrygate/shared';
import { useWatchlist } from '@/api/security';
import { ActionButton, ActiveTag, ResponsiveList } from '@/features/admin/users/listParts';
import { WatchlistActionTag } from '@/features/security/WatchlistActionTag';
import { WatchlistDrawer } from '@/features/security/WatchlistDrawer';
import { WatchlistStatusModal } from '@/features/security/WatchlistStatusModal';
import { useLabels } from '@/i18n/labels';
import { formatDate } from '@/lib/format';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

type ActiveFilter = 'true' | 'false' | 'all';
type ActionFilter = WatchlistActionType | 'all';

/** Watchlist page. */
export default function WatchlistPage() {
  const t = useLabels();
  const [messageApi, holder] = message.useMessage();
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<ActionFilter>('all');
  const [active, setActive] = useState<ActiveFilter>('true');
  const [drawer, setDrawer] = useState<{ entry?: WatchlistEntry } | null>(null);
  const [statusFor, setStatusFor] = useState<WatchlistEntry | null>(null);
  /** An entry to open once the (unfiltered) list has it: "View existing entry" after a duplicate. */
  const [focusId, setFocusId] = useState<string | null>(null);

  const debounced = useDebouncedValue(search.trim());
  const list = useWatchlist({
    search: debounced || undefined,
    action: action === 'all' ? undefined : action,
    active: active === 'all' ? undefined : active,
  });

  const viewExisting = (entryId: string) => {
    setDrawer(null);
    setStatusFor(null);
    setSearch('');
    setAction('all');
    setActive('all');
    setFocusId(entryId);
  };
  // The drawer opens on the focused entry as soon as the unfiltered list contains it.
  const focused = focusId ? list.data?.find((e) => e.id === focusId) : undefined;
  const drawerState = drawer ?? (focused ? { entry: focused } : null);

  const renderActions = (entry: WatchlistEntry) => (
    <Flex gap={6} wrap>
      <ActionButton label={t('users.edit')} onClick={() => setDrawer({ entry })} />
      <Button
        size="small"
        danger={entry.isActive}
        onClick={() => setStatusFor(entry)}
        aria-label={`${t(entry.isActive ? 'watchlist.deactivate' : 'watchlist.reactivate')}: ${entry.name}`}
      >
        {t(entry.isActive ? 'watchlist.deactivate' : 'watchlist.reactivate')}
      </Button>
    </Flex>
  );

  const columns: ColumnsType<WatchlistEntry> = [
    {
      title: t('watchlist.col.name'),
      width: 170,
      render: (_, e) => <strong>{e.name}</strong>,
    },
    { title: t('watchlist.col.mobile'), width: 130, render: (_, e) => e.mobile ?? '—' },
    { title: t('watchlist.col.id'), width: 140, render: (_, e) => e.idNumberMasked ?? '—' },
    {
      title: t('watchlist.col.action'),
      width: 110,
      render: (_, e) => <WatchlistActionTag action={e.action} />,
    },
    { title: t('watchlist.col.reason'), width: 260, render: (_, e) => e.reason },
    { title: t('watchlist.col.addedBy'), width: 140, render: (_, e) => e.createdBy?.name ?? '—' },
    { title: t('watchlist.col.date'), width: 110, render: (_, e) => formatDate(e.createdAt) },
    {
      title: t('watchlist.col.status'),
      width: 110,
      render: (_, e) => <ActiveTag active={e.isActive} />,
    },
    { title: t('users.col.actions'), width: 190, render: (_, e) => renderActions(e) },
  ];

  const hasFilters = debounced !== '' || action !== 'all' || active !== 'true';

  return (
    <div style={{ maxWidth: 1400 }}>
      {holder}
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('watchlist.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('watchlist.intro')}</Typography.Paragraph>

      <Flex vertical gap={16}>
        <Flex gap={12} wrap align="center" justify="space-between" className="eg-toolbar">
          <Flex gap={12} wrap align="center" className="eg-filters">
            <Input.Search
              allowClear
              size="large"
              style={{ flex: '1 1 240px', minWidth: 0, maxWidth: 360 }}
              placeholder={t('watchlist.search')}
              aria-label={t('watchlist.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select<ActionFilter>
              size="large"
              style={{ width: 160 }}
              aria-label={t('watchlist.filter.action')}
              value={action}
              onChange={setAction}
              options={[
                { value: 'all', label: t('watchlist.filter.allActions') },
                { value: 'ALERT', label: t('watchlist.action.ALERT') },
                { value: 'BLOCK', label: t('watchlist.action.BLOCK') },
              ]}
            />
            <Select<ActiveFilter>
              size="large"
              style={{ width: 160 }}
              aria-label={t('watchlist.filter.status')}
              value={active}
              onChange={setActive}
              options={[
                { value: 'true', label: t('users.status.active') },
                { value: 'false', label: t('users.status.inactive') },
                { value: 'all', label: t('users.filter.all') },
              ]}
            />
          </Flex>
          <Flex gap={8} className="eg-toolbar-actions">
            <Button
              size="large"
              icon={<ReloadOutlined />}
              aria-label={t('common.retry')}
              loading={list.isFetching && !list.isLoading}
              onClick={() => void list.refetch()}
            />
            <Button
              type="primary"
              size="large"
              icon={<PlusOutlined />}
              onClick={() => setDrawer({})}
            >
              {t('watchlist.add')}
            </Button>
          </Flex>
        </Flex>

        <ResponsiveList<WatchlistEntry>
          rows={list.data}
          columns={columns}
          loading={list.isLoading}
          error={list.isError ? list.error : undefined}
          onRetry={() => void list.refetch()}
          emptyText={hasFilters ? t('watchlist.empty.filtered') : t('watchlist.empty')}
          emptyHint={hasFilters ? t('empty.tryOther') : t('watchlist.empty.hint')}
          emptyAction={
            hasFilters
              ? undefined
              : { label: t('watchlist.add'), icon: <PlusOutlined />, onClick: () => setDrawer({}) }
          }
          renderCard={(e) => (
            <Flex vertical gap={8}>
              <Flex justify="space-between" align="start" gap={8}>
                <div>
                  <strong>{e.name}</strong>
                  <div>{e.mobile ?? '—'}</div>
                  {e.idNumberMasked && (
                    <Typography.Text type="secondary">{e.idNumberMasked}</Typography.Text>
                  )}
                </div>
                <Flex vertical gap={4} align="flex-end">
                  <WatchlistActionTag action={e.action} />
                  <ActiveTag active={e.isActive} />
                </Flex>
              </Flex>
              <Typography.Text>{e.reason}</Typography.Text>
              <Typography.Text type="secondary">
                {t('watchlist.addedLine', {
                  name: e.createdBy?.name ?? '—',
                  date: formatDate(e.createdAt),
                })}
              </Typography.Text>
              {renderActions(e)}
            </Flex>
          )}
        />
      </Flex>

      <WatchlistDrawer
        open={drawerState !== null}
        entry={drawerState?.entry}
        onClose={() => {
          setDrawer(null);
          setFocusId(null);
        }}
        onViewExisting={viewExisting}
        onCreated={(e) => void messageApi.success(t('watchlist.created', { name: e.name }))}
        onUpdated={(e) => void messageApi.success(t('watchlist.updated', { name: e.name }))}
        onGone={() => void list.refetch()}
      />
      <WatchlistStatusModal
        entry={statusFor}
        onClose={() => setStatusFor(null)}
        onViewExisting={viewExisting}
        onDone={(e) =>
          void messageApi.success(
            t(e.isActive ? 'watchlist.reactivated' : 'watchlist.deactivated', { name: e.name }),
          )
        }
      />
    </div>
  );
}
