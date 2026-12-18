/**
 * @file features/admin/users/UsersList.tsx
 * @module web/features/admin/users
 *
 * The one Users list of /admin/users (ADR-041): everybody who can sign in (guards, hosts, admins,
 * auditors, directors). Table (cards on small screens) with name, email / mobile, role, sites, a
 * "Receives visitors" tag, status (Active, Inactive, Locked, No password) and last login; search
 * box plus role, status and "receives visitors" filters (server side). The employee code of a
 * host is shown as a small secondary detail only. Row actions: Edit,
 * Set / Reset password, Unlock (only while locked), Deactivate / Reactivate (confirm first, with an
 * Undo in the toast). On your own row, Deactivate is disabled with a tooltip (the API also answers
 * 409 CANNOT_MODIFY_SELF). "Import users" opens the lazy CSV import wizard (ADR-027).
 * Layout: page header (title, one-line help, Import / Add user), a filter bar, then the table in
 * a card with fixed column widths (ellipsis + tooltip on long text) and the row actions as quiet
 * links pinned to the right while the table scrolls sideways on a narrow window.
 * Governing permission: user.manage (the page route); data: `GET /admin/users`.
 */
import { lazy, Suspense, useState } from 'react';
import { Button, Flex, Input, Select, Tag, Tooltip, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import type { AdminUser } from '@entrygate/shared';
import {
  useAdminRoles,
  useAdminUsers,
  useResetUserPassword,
  useSetUserActive,
  useUnlockUser,
} from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useAuth } from '@/auth/authContext';
import { FilterBar, PageHeader } from '@/components/PageHeader';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { useDebouncedValue } from '@/lib/useDebouncedValue';
import { ActionButton, ResponsiveList, ToggleActiveButton, UserStatusTag } from './listParts';
import { CredentialsModal, SecretModal } from './SecretModal';
import { UserDrawer } from './UserDrawer';
import { isOwnAccount, userStatus } from './usersModel';

/** The import wizard is its own chunk: only admins who click "Import users" download it. */
const EmployeeImportModal = lazy(() =>
  import('@/features/admin/import/EmployeeImportModal').then((m) => ({
    default: m.EmployeeImportModal,
  })),
);

type Tri = 'all' | 'true' | 'false';

/** What the one-time hand-over sheet shows. */
interface Handover {
  user: AdminUser;
  password: string;
}

/** The users list with its filters, row actions, drawer and dialogs. */
export function UsersList({ initialSearch = '' }: { initialSearch?: string }) {
  const t = useLabels();
  const { user: me } = useAuth();
  const [messageApi, holder] = message.useMessage();
  const [search, setSearch] = useState(initialSearch);
  const [roleId, setRoleId] = useState<string | undefined>();
  const [active, setActive] = useState<Tri>('all');
  const [receives, setReceives] = useState<Tri>('all');
  const [drawer, setDrawer] = useState<{ user?: AdminUser } | null>(null);
  const [passwordFor, setPasswordFor] = useState<AdminUser | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const debounced = useDebouncedValue(search.trim());
  const roles = useAdminRoles();
  const list = useAdminUsers({
    search: debounced || undefined,
    roleId,
    active: active === 'all' ? undefined : active,
    receivesVisitors: receives === 'all' ? undefined : receives,
  });
  const setUserActive = useSetUserActive();
  const unlock = useUnlockUser();
  const resetPassword = useResetUserPassword();

  const fail = (error: unknown) => void messageApi.error(t(errorLabelKey(error)));

  const toggleActive = (user: AdminUser) => {
    const next = !user.isActive;
    setUserActive.mutate(
      { id: user.id, isActive: next },
      {
        onError: fail,
        onSuccess: () => {
          const key = next ? 'users.reactivated' : 'users.deactivated';
          messageApi.success({
            key: `active-${user.id}`,
            duration: 6,
            content: (
              <span>
                {t(key, { name: user.name })}{' '}
                <Button
                  type="link"
                  size="small"
                  onClick={() => {
                    messageApi.destroy(`active-${user.id}`);
                    setUserActive.mutate(
                      { id: user.id, isActive: !next },
                      {
                        onError: fail,
                        onSuccess: () => void messageApi.success(t('users.undone')),
                      },
                    );
                  }}
                >
                  {t('users.undo')}
                </Button>
              </span>
            ),
          });
        },
      },
    );
  };

  /** Row actions: quiet text links in the table (`link`), outlined buttons in a phone card. */
  const renderActions = (user: AdminUser, link = false) => {
    const own = isOwnAccount(user.id, me?.id);
    return (
      <Flex gap={link ? 0 : 6} wrap={!link} align="center">
        <ActionButton link={link} label={t('users.edit')} onClick={() => setDrawer({ user })} />
        <ActionButton
          link={link}
          label={t(user.hasPassword ? 'users.password.reset' : 'users.password.set')}
          disabledReason={user.email || user.phone ? undefined : t('users.password.needsContact')}
          onClick={() => setPasswordFor(user)}
        />
        {user.isLocked && (
          <ActionButton
            link={link}
            label={t('users.unlock')}
            loading={unlock.isPending && unlock.variables === user.id}
            onClick={() =>
              unlock.mutate(user.id, {
                onError: fail,
                onSuccess: () => void messageApi.success(t('users.unlocked', { name: user.name })),
              })
            }
          />
        )}
        <ToggleActiveButton
          link={link}
          isActive={user.isActive}
          disabledReason={own && user.isActive ? t('users.self.deactivate') : undefined}
          loading={setUserActive.isPending && setUserActive.variables?.id === user.id}
          onConfirm={() => toggleActive(user)}
        />
      </Flex>
    );
  };

  const sitesText = (user: AdminUser) =>
    user.sites.length === 0 ? '—' : user.sites.map((s) => s.name).join(', ');

  /** One line with an ellipsis; the full text is in the tooltip. */
  const clipped = (text: string) => (
    <Tooltip title={text}>
      <Typography.Text ellipsis style={{ maxWidth: '100%', display: 'block' }}>
        {text}
      </Typography.Text>
    </Tooltip>
  );

  const receivesTag = (user: AdminUser) =>
    user.receivesVisitors ? (
      <Tag color="geekblue" style={{ margin: 0 }}>
        {t('users.receives.tag')}
      </Tag>
    ) : null;

  /** Email and mobile, one under the other (either may be missing), then the host code. */
  const loginText = (u: AdminUser) => (
    <div>
      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={u.email ?? undefined}>
        {u.email ?? (u.phone ? '' : '—')}
      </div>
      {u.phone && <div>{u.phone}</div>}
      {u.employeeCode && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {u.employeeCode}
        </Typography.Text>
      )}
    </div>
  );

  const columns: ColumnsType<AdminUser> = [
    {
      title: t('users.col.name'),
      width: 170,
      render: (_, u) => (
        <Flex align="center" gap={6} style={{ minWidth: 0 }}>
          <Typography.Text strong ellipsis style={{ minWidth: 0 }}>
            {u.name}
          </Typography.Text>
          {isOwnAccount(u.id, me?.id) && <Tag style={{ margin: 0 }}>{t('users.you')}</Tag>}
        </Flex>
      ),
    },
    { title: t('users.col.login'), width: 210, render: (_, u) => loginText(u) },
    {
      // The "Receives visitors" chip sits under the role: one column less keeps the table inside
      // the content width at 1280-1440 px, where a separate column forced a sideways scroll.
      title: t('users.col.role'),
      width: 150,
      render: (_, u) => (
        <Flex vertical gap={4} align="flex-start">
          <Tag color="blue" style={{ margin: 0 }}>
            {u.role.name}
          </Tag>
          {receivesTag(u)}
        </Flex>
      ),
    },
    { title: t('users.col.sites'), width: 110, render: (_, u) => clipped(sitesText(u)) },
    {
      title: t('users.col.status'),
      width: 110,
      render: (_, u) => <UserStatusTag status={userStatus(u)} />,
    },
    {
      title: t('users.col.lastLogin'),
      width: 130,
      render: (_, u) => (u.lastLoginAt ? formatDateTime(u.lastLoginAt) : t('users.never')),
    },
    {
      title: t('users.col.actions'),
      width: 250,
      fixed: 'right',
      render: (_, u) => renderActions(u, true),
    },
  ];

  const hasFilters =
    debounced !== '' || roleId !== undefined || active !== 'all' || receives !== 'all';

  return (
    <Flex vertical>
      {holder}
      <PageHeader
        title={t('admin.users.title')}
        description={t('users.intro')}
        actions={
          <>
            <Button size="large" icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
              {t('import.button')}
            </Button>
            <Button
              type="primary"
              size="large"
              icon={<PlusOutlined />}
              onClick={() => setDrawer({})}
            >
              {t('users.add')}
            </Button>
          </>
        }
      />
      <FilterBar
        actions={
          <Button
            icon={<ReloadOutlined />}
            aria-label={t('common.retry')}
            loading={list.isFetching && !list.isLoading}
            onClick={() => void list.refetch()}
          />
        }
      >
        <Input.Search
          allowClear
          style={{ width: 320 }}
          placeholder={t('users.search')}
          aria-label={t('users.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select
          allowClear
          style={{ width: 190 }}
          placeholder={t('users.filter.role')}
          aria-label={t('users.filter.role')}
          value={roleId}
          loading={roles.isLoading}
          options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
          onChange={(v: string | undefined) => setRoleId(v)}
        />
        <Select<Tri>
          style={{ width: 150 }}
          aria-label={t('users.filter.status')}
          value={active}
          options={[
            { value: 'all', label: t('users.filter.all') },
            { value: 'true', label: t('users.status.active') },
            { value: 'false', label: t('users.status.inactive') },
          ]}
          onChange={setActive}
        />
        <Select<Tri>
          style={{ width: 210 }}
          aria-label={t('users.filter.receives')}
          value={receives}
          options={[
            { value: 'all', label: t('users.filter.receives.all') },
            { value: 'true', label: t('users.filter.receives.yes') },
            { value: 'false', label: t('users.filter.receives.no') },
          ]}
          onChange={setReceives}
        />
      </FilterBar>

      <ResponsiveList<AdminUser>
        framed
        scrollX={1100}
        rows={list.data}
        columns={columns}
        loading={list.isLoading}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        emptyText={hasFilters ? t('users.empty.filtered') : t('users.empty')}
        emptyHint={hasFilters ? t('empty.tryOther') : t('users.empty.hint')}
        emptyAction={
          hasFilters
            ? undefined
            : { label: t('users.add'), icon: <PlusOutlined />, onClick: () => setDrawer({}) }
        }
        renderCard={(u) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="start" gap={8}>
              <div>
                <strong>{u.name}</strong>
                {isOwnAccount(u.id, me?.id) && (
                  <Tag style={{ marginLeft: 6 }}>{t('users.you')}</Tag>
                )}
                {loginText(u)}
              </div>
              <UserStatusTag status={userStatus(u)} />
            </Flex>
            <Flex gap={6} wrap align="center">
              <Tag color="blue">{u.role.name}</Tag>
              {receivesTag(u)}
              <Typography.Text type="secondary">{sitesText(u)}</Typography.Text>
            </Flex>
            <Typography.Text type="secondary">
              {t('users.col.lastLogin')}:{' '}
              {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : t('users.never')}
            </Typography.Text>
            {renderActions(u)}
          </Flex>
        )}
      />

      <UserDrawer
        open={drawer !== null}
        user={drawer?.user}
        currentUserId={me?.id}
        onClose={() => setDrawer(null)}
        onCreated={(user, password) => {
          void messageApi.success(t('users.created', { name: user.name }));
          if (password) setHandover({ user, password });
        }}
        onUpdated={(user) => void messageApi.success(t('users.updated', { name: user.name }))}
      />

      {passwordFor && (
        <SecretModal
          personName={passwordFor.name}
          onClose={() => setPasswordFor(null)}
          onSaved={() =>
            void messageApi.success(t('users.password.saved', { name: passwordFor.name }))
          }
          onSubmit={(password) =>
            resetPassword.mutateAsync({ id: passwordFor.id, body: { password } })
          }
        />
      )}

      {handover && (
        <CredentialsModal
          personName={handover.user.name}
          email={handover.user.email ?? undefined}
          phone={handover.user.phone ?? undefined}
          password={handover.password}
          onClose={() => setHandover(null)}
        />
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <EmployeeImportModal open onClose={() => setImportOpen(false)} />
        </Suspense>
      )}
    </Flex>
  );
}
