/**
 * @file features/admin/users/StaffTab.tsx
 * @module web/features/admin/users
 *
 * The "Staff logins" tab of /admin/users: guards, security admins, admins and auditors.
 * Table (cards on small screens) with name, email / employee code, role, sites, status (Active,
 * Inactive, Locked) and last login; search box plus role and status filters (server side). Row
 * actions: Edit, Reset password, Set PIN, Unlock (only while locked), Deactivate / Reactivate
 * (confirm first, with an Undo in the toast). On your own row, Deactivate is disabled with a
 * tooltip (the API also answers 409 CANNOT_MODIFY_SELF).
 * Governing permission: user.manage (the page route); data: `GET /admin/users`.
 */
import { useState } from 'react';
import { Button, Flex, Input, Select, Tag, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { StaffUser } from '@entrygate/shared';
import {
  useAdminRoles,
  useResetStaffPassword,
  useResetStaffPin,
  useSetStaffActive,
  useStaffUsers,
  useUnlockStaffUser,
} from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useAuth } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { useDebouncedValue } from '@/lib/useDebouncedValue';
import { ActionButton, ResponsiveList, StaffStatusTag, ToggleActiveButton } from './listParts';
import { CredentialsModal, SecretModal } from './SecretModal';
import { StaffUserDrawer } from './StaffUserDrawer';
import { isOwnAccount, staffStatus } from './usersModel';

type ActiveFilter = 'all' | 'true' | 'false';

/** What the secret dialog is currently open for. */
interface SecretTarget {
  kind: 'password' | 'pin';
  user: StaffUser;
}

/** What the one-time hand-over sheet shows. */
interface Handover {
  user: StaffUser;
  password?: string;
  pin?: string;
}

/** Staff logins tab. */
export function StaffTab({ initialSearch = '' }: { initialSearch?: string }) {
  const t = useLabels();
  const { user: me } = useAuth();
  const [messageApi, holder] = message.useMessage();
  const [search, setSearch] = useState(initialSearch);
  const [roleId, setRoleId] = useState<string | undefined>();
  const [active, setActive] = useState<ActiveFilter>('all');
  const [drawer, setDrawer] = useState<{ user?: StaffUser } | null>(null);
  const [secret, setSecret] = useState<SecretTarget | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);

  const debounced = useDebouncedValue(search.trim());
  const roles = useAdminRoles();
  const list = useStaffUsers({
    search: debounced || undefined,
    roleId,
    active: active === 'all' ? undefined : active,
  });
  const setStaffActive = useSetStaffActive();
  const unlock = useUnlockStaffUser();
  const resetPassword = useResetStaffPassword();
  const resetPin = useResetStaffPin();

  const fail = (error: unknown) => void messageApi.error(t(errorLabelKey(error)));

  const toggleActive = (user: StaffUser) => {
    const next = !user.isActive;
    setStaffActive.mutate(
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
                    setStaffActive.mutate(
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

  const renderActions = (user: StaffUser) => {
    const own = isOwnAccount(user.id, me?.id);
    return (
      <Flex gap={6} wrap>
        <ActionButton label={t('users.edit')} onClick={() => setDrawer({ user })} />
        <ActionButton
          label={t('users.password.reset')}
          disabledReason={user.email ? undefined : t('users.password.needsEmail')}
          onClick={() => setSecret({ kind: 'password', user })}
        />
        <ActionButton
          label={t('users.pin.set')}
          disabledReason={user.employeeCode ? undefined : t('users.pin.needsCode')}
          onClick={() => setSecret({ kind: 'pin', user })}
        />
        {user.isLocked && (
          <ActionButton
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
          isActive={user.isActive}
          deactivateText="users.deactivate.staffText"
          disabledReason={own && user.isActive ? t('users.self.deactivate') : undefined}
          loading={setStaffActive.isPending && setStaffActive.variables?.id === user.id}
          onConfirm={() => toggleActive(user)}
        />
      </Flex>
    );
  };

  const sitesText = (user: StaffUser) =>
    user.sites.length === 0 ? '—' : user.sites.map((s) => s.name).join(', ');

  const columns: ColumnsType<StaffUser> = [
    {
      title: t('users.col.name'),
      width: 170,
      render: (_, u) => (
        <div>
          <strong>{u.name}</strong>
          {isOwnAccount(u.id, me?.id) && <Tag style={{ marginLeft: 6 }}>{t('users.you')}</Tag>}
          {u.phone && (
            <div>
              <Typography.Text type="secondary" style={{ whiteSpace: 'nowrap' }}>
                {u.phone}
              </Typography.Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('users.col.login'),
      width: 200,
      render: (_, u) => (
        <div>
          <div>{u.email ?? '—'}</div>
          {u.employeeCode && <Typography.Text type="secondary">{u.employeeCode}</Typography.Text>}
        </div>
      ),
    },
    {
      title: t('users.col.role'),
      width: 120,
      render: (_, u) => <Tag color="blue">{u.role.name}</Tag>,
    },
    { title: t('users.col.sites'), width: 100, render: (_, u) => sitesText(u) },
    {
      title: t('users.col.status'),
      width: 110,
      render: (_, u) => <StaffStatusTag status={staffStatus(u)} />,
    },
    {
      title: t('users.col.lastLogin'),
      width: 130,
      render: (_, u) => (u.lastLoginAt ? formatDateTime(u.lastLoginAt) : t('users.never')),
    },
    { title: t('users.col.actions'), width: 240, render: (_, u) => renderActions(u) },
  ];

  const hasFilters = debounced !== '' || roleId !== undefined || active !== 'all';

  return (
    <Flex vertical gap={16}>
      {holder}
      <Flex gap={12} wrap align="center" justify="space-between" className="eg-toolbar">
        <Flex gap={12} wrap align="center" className="eg-filters">
          <Input.Search
            allowClear
            size="large"
            style={{ width: 340 }}
            placeholder={t('users.search.staff')}
            aria-label={t('users.search.staff')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            allowClear
            size="large"
            style={{ width: 200 }}
            placeholder={t('users.filter.role')}
            aria-label={t('users.filter.role')}
            value={roleId}
            loading={roles.isLoading}
            options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
            onChange={(v: string | undefined) => setRoleId(v)}
          />
          <Select<ActiveFilter>
            size="large"
            style={{ width: 160 }}
            aria-label={t('users.filter.status')}
            value={active}
            options={[
              { value: 'all', label: t('users.filter.all') },
              { value: 'true', label: t('users.status.active') },
              { value: 'false', label: t('users.status.inactive') },
            ]}
            onChange={setActive}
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
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setDrawer({})}>
            {t('users.staff.add')}
          </Button>
        </Flex>
      </Flex>

      <ResponsiveList<StaffUser>
        rows={list.data}
        columns={columns}
        loading={list.isLoading}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        emptyText={hasFilters ? t('users.empty.filtered') : t('users.empty.staff')}
        emptyHint={hasFilters ? t('empty.tryOther') : t('users.empty.staff.hint')}
        emptyAction={
          hasFilters
            ? undefined
            : { label: t('users.staff.add'), icon: <PlusOutlined />, onClick: () => setDrawer({}) }
        }
        renderCard={(u) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="start" gap={8}>
              <div>
                <strong>{u.name}</strong>
                {isOwnAccount(u.id, me?.id) && (
                  <Tag style={{ marginLeft: 6 }}>{t('users.you')}</Tag>
                )}
                <div>{u.email ?? '—'}</div>
                {u.employeeCode && (
                  <Typography.Text type="secondary">{u.employeeCode}</Typography.Text>
                )}
              </div>
              <StaffStatusTag status={staffStatus(u)} />
            </Flex>
            <Flex gap={6} wrap>
              <Tag color="blue">{u.role.name}</Tag>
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

      <StaffUserDrawer
        open={drawer !== null}
        user={drawer?.user}
        currentUserId={me?.id}
        onClose={() => setDrawer(null)}
        onCreated={(user, secrets) => {
          void messageApi.success(t('users.created', { name: user.name }));
          if (secrets.password || secrets.pin) setHandover({ user, ...secrets });
        }}
        onUpdated={(user) => void messageApi.success(t('users.updated', { name: user.name }))}
      />

      {secret && (
        <SecretModal
          kind={secret.kind}
          personName={secret.user.name}
          onClose={() => setSecret(null)}
          onSaved={() =>
            void messageApi.success(
              t(secret.kind === 'password' ? 'users.password.saved' : 'users.pin.saved', {
                name: secret.user.name,
              }),
            )
          }
          onSubmit={(value) =>
            secret.kind === 'password'
              ? resetPassword.mutateAsync({ id: secret.user.id, body: { password: value } })
              : resetPin.mutateAsync({ id: secret.user.id, body: { pin: value } })
          }
        />
      )}

      {handover && (
        <CredentialsModal
          personName={handover.user.name}
          email={handover.user.email ?? undefined}
          employeeCode={handover.user.employeeCode ?? undefined}
          password={handover.password}
          pin={handover.pin}
          onClose={() => setHandover(null)}
        />
      )}
    </Flex>
  );
}
