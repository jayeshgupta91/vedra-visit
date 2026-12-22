/**
 * @file pages/admin/InvitesPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Invites" (`/admin/invites`, ADR-038, ADR-039). Every invite of the organisation with
 * date range, site, status and text filters (`GET /invites`), as a table on a desktop and cards on
 * a phone. A row opens a drawer with the people and the edit / cancel actions; "New invite" opens a
 * drawer with the shared `InviteForm` in admin mode, where the admin picks the host
 * (`hostEmployeeId`, "invite on behalf of"; its action row is pinned to the drawer's bottom edge). Refreshed by the live stream and by polling.
 * Governing permission: invite.manage (route). Config: `invite.enabled` (the form says so when off).
 */
import { useEffect, useState } from 'react';
import { Button, Drawer, Flex, Input, Select, Tag, Tooltip, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { INVITE_STATUSES, type Invite, type InviteStatus } from '@entrygate/shared';
import { useAllInvites } from '@/api/invites';
import { useAuth } from '@/auth/authContext';
import { FilterBar, PageHeader } from '@/components/PageHeader';
import { ResponsiveList } from '@/components/ResponsiveList';
import { InviteCard } from '@/features/invites/InviteCard';
import { InviteForm } from '@/features/invites/InviteForm';
import {
  addDays,
  fmtWindow,
  INVITE_STATUS_TAG,
  inviteCountsText,
  localDate,
} from '@/features/invites/inviteFormat';
import { useLabels } from '@/i18n/labels';
import { useDrawerWidth } from '@/lib/useMediaQuery';

/** The admin invites page. */
export default function InvitesPage() {
  const t = useLabels();
  const { user } = useAuth();
  const [messageApi, holder] = message.useMessage();
  const today = localDate();
  const [from, setFrom] = useState(addDays(today, -7));
  const [to, setTo] = useState(addDays(today, 30));
  const [siteId, setSiteId] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<InviteStatus | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const drawerWidth = useDrawerWidth(560);

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const invites = useAllInvites({ from, to, siteId, status, q: q || undefined });
  // The drawer shows the live copy of the invite, so an edit or a push update is reflected at once.
  const open = invites.data?.find((i) => i.id === openId) ?? null;

  const statusTag = (s: InviteStatus) => (
    <Tag color={INVITE_STATUS_TAG[s].color} style={{ margin: 0 }}>
      {t(INVITE_STATUS_TAG[s].key)}
    </Tag>
  );
  const peopleText = (i: Invite) => inviteCountsText(t, i.counts);

  /** One line with an ellipsis; the full text is in the tooltip. */
  const clipped = (text: string) => (
    <Tooltip title={text}>
      <Typography.Text ellipsis style={{ display: 'block' }}>
        {text}
      </Typography.Text>
    </Tooltip>
  );

  const columns: ColumnsType<Invite> = [
    {
      title: t('inv.col.when'),
      key: 'when',
      width: 240,
      render: (_, i) => fmtWindow(i.expectedFrom, i.expectedTo, t('inv.anyTime')),
    },
    {
      title: t('inv.col.host'),
      key: 'host',
      width: 170,
      render: (_, i) => clipped(i.host.name),
    },
    {
      title: t('inv.col.people'),
      key: 'people',
      width: 230,
      render: (_, i) => peopleText(i),
    },
    { title: t('inv.col.site'), key: 'site', width: 140, render: (_, i) => clipped(i.site.name) },
    { title: t('inv.col.purpose'), key: 'purpose', render: (_, i) => clipped(i.purpose) },
    {
      title: t('inv.col.status'),
      key: 'status',
      width: 120,
      render: (_, i) => statusTag(i.status),
    },
  ];

  return (
    <Flex vertical>
      {holder}
      <PageHeader
        title={t('inv.admin.title')}
        description={t('inv.admin.intro')}
        actions={
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined />}
            onClick={() => setCreating(true)}
          >
            {t('inv.admin.new')}
          </Button>
        }
      />

      <FilterBar>
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('inv.admin.from')}
          value={from}
          max={to}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
        />
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('inv.admin.to')}
          value={to}
          min={from}
          onChange={(e) => e.target.value && setTo(e.target.value)}
        />
        {(user?.sites.length ?? 0) > 1 && (
          <Select
            allowClear
            style={{ width: 190 }}
            aria-label={t('inv.admin.site')}
            placeholder={t('inv.admin.site')}
            value={siteId}
            options={user?.sites.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(v) => setSiteId(v)}
          />
        )}
        <Select
          allowClear
          style={{ width: 170 }}
          aria-label={t('inv.admin.status')}
          placeholder={t('inv.admin.status')}
          value={status}
          options={INVITE_STATUSES.map((s) => ({ value: s, label: t(INVITE_STATUS_TAG[s].key) }))}
          onChange={(v) => setStatus(v)}
        />
        <Input
          allowClear
          prefix={<SearchOutlined />}
          style={{ width: 300 }}
          placeholder={t('inv.admin.search')}
          aria-label={t('inv.admin.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </FilterBar>

      <ResponsiveList<Invite>
        framed
        scrollX={1000}
        rows={invites.data}
        columns={columns}
        loading={invites.isLoading}
        error={invites.error}
        onRetry={() => void invites.refetch()}
        emptyText={t('inv.admin.empty')}
        emptyHint={t('inv.admin.empty.hint')}
        emptyAction={{
          label: t('inv.admin.new'),
          icon: <PlusOutlined />,
          onClick: () => setCreating(true),
        }}
        onRowClick={(i) => setOpenId(i.id)}
        rowLabel={(i) =>
          `${i.host.name}, ${fmtWindow(i.expectedFrom, i.expectedTo, t('inv.anyTime'))}`
        }
        pageSize={50}
        renderCard={(i) => (
          <Flex vertical gap={4}>
            <Flex justify="space-between" gap={8} align="start">
              <Typography.Text strong>
                {fmtWindow(i.expectedFrom, i.expectedTo, t('inv.anyTime'))}
              </Typography.Text>
              {statusTag(i.status)}
            </Flex>
            <Typography.Text>{t('inv.card.host', { name: i.host.name })}</Typography.Text>
            <Typography.Text type="secondary">{peopleText(i)}</Typography.Text>
            <Typography.Text type="secondary">{i.purpose}</Typography.Text>
          </Flex>
        )}
      />

      <Drawer
        open={!!open}
        onClose={() => setOpenId(null)}
        size={drawerWidth}
        title={open ? open.host.name : ''}
        destroyOnHidden
      >
        {open && <InviteCard invite={open} bare />}
      </Drawer>

      <Drawer
        open={creating}
        onClose={() => setCreating(false)}
        size={drawerWidth}
        title={t('inv.new.onBehalf')}
        destroyOnHidden
      >
        <InviteForm
          admin
          onCreated={(invite) => {
            setCreating(false);
            setOpenId(invite.id);
            void messageApi.success(t('inv.form.done.title'));
          }}
        />
      </Drawer>
    </Flex>
  );
}
