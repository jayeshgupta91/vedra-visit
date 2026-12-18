/**
 * @file pages/admin/RolesPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Roles & permissions" (ADR-027). Every role of the organisation (system and custom) as a
 * table that collapses to cards on a phone: name, code, System / Custom and Locked chips, how many
 * people have it and how many permissions it grants. "New role" and "Edit" open the role editor
 * drawer (grouped permission checklist; a locked role such as ADMIN opens read-only; permissions
 * the logged-in admin does not hold are disabled). A custom role nobody has can be deleted behind a
 * confirmation. Custom roles then appear in the staff role select of Users & hosts (that picker is
 * refreshed after every change). Changes reach users within 15 minutes or at their next login.
 * Governing permission: user.manage (route in app/routes.tsx); data: `GET /admin/roles/all`.
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Flex, Popconfirm, Tag, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { LockOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { RoleAdmin } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useDeleteRole, useRoleList } from '@/api/orgAdmin';
import { useAuth } from '@/auth/authContext';
import { RoleDrawer } from '@/features/admin/roles/RoleDrawer';
import { deleteBlockedReason } from '@/features/admin/roles/roleModel';
import { ActionButton, ResponsiveList } from '@/features/admin/users/listParts';
import { useLabels } from '@/i18n/labels';

/** Roles & permissions page. */
export default function RolesPage() {
  const t = useLabels();
  const { user } = useAuth();
  const [messageApi, holder] = message.useMessage();
  const list = useRoleList();
  const del = useDeleteRole();
  const [drawer, setDrawer] = useState<{ role?: RoleAdmin } | null>(null);
  /** What the logged-in admin holds: the only permissions they may hand out. */
  const held = useMemo(() => new Set<string>(user?.permissions ?? []), [user]);

  const remove = (role: RoleAdmin) =>
    del.mutate(role.id, {
      onError: (e) => void messageApi.error(t(errorLabelKey(e))),
      onSuccess: () => void messageApi.success(t('roles.deleted', { name: role.name })),
    });

  const tags = (role: RoleAdmin) => (
    <Flex gap={4} wrap>
      <Tag color={role.isSystem ? 'blue' : 'purple'}>
        {t(role.isSystem ? 'roles.tag.system' : 'roles.tag.custom')}
      </Tag>
      {role.isLocked && (
        <Tag icon={<LockOutlined aria-hidden />} color="gold">
          {t('roles.tag.locked')}
        </Tag>
      )}
    </Flex>
  );

  const renderActions = (role: RoleAdmin) => {
    const blocked = deleteBlockedReason(role);
    return (
      <Flex gap={6} wrap>
        <ActionButton
          label={t(role.isLocked ? 'roles.viewShort' : 'users.edit')}
          onClick={() => setDrawer({ role })}
        />
        {blocked === 'inUse' && (
          <ActionButton
            label={t('roles.delete')}
            danger
            disabledReason={t('roles.delete.inUse', { n: role.userCount })}
          />
        )}
        {blocked === null && (
          <Popconfirm
            title={t('roles.delete.title', { name: role.name })}
            description={t('roles.delete.text')}
            okText={t('roles.delete')}
            okButtonProps={{ danger: true }}
            cancelText={t('common.cancel')}
            onConfirm={() => remove(role)}
          >
            <Button
              size="small"
              danger
              loading={del.isPending && del.variables === role.id}
              aria-label={`${t('roles.delete')} ${role.name}`}
            >
              {t('roles.delete')}
            </Button>
          </Popconfirm>
        )}
      </Flex>
    );
  };

  const columns: ColumnsType<RoleAdmin> = [
    {
      title: t('roles.col.name'),
      render: (_, r) => (
        <div>
          <strong>{r.name}</strong>
          {r.description && (
            <div>
              <Typography.Text type="secondary">{r.description}</Typography.Text>
            </div>
          )}
        </div>
      ),
    },
    { title: t('roles.col.code'), width: 160, render: (_, r) => <Tag>{r.code}</Tag> },
    { title: t('roles.col.type'), width: 170, render: (_, r) => tags(r) },
    { title: t('roles.col.users'), width: 90, align: 'right', render: (_, r) => r.userCount },
    {
      title: t('roles.col.permissions'),
      width: 120,
      align: 'right',
      render: (_, r) => r.permissions.length,
    },
    { title: t('users.col.actions'), width: 190, render: (_, r) => renderActions(r) },
  ];

  return (
    <div style={{ maxWidth: 1400 }}>
      {holder}
      <Flex justify="space-between" align="start" gap={12} wrap>
        <div style={{ minWidth: 0, flex: '1 1 280px' }}>
          <Typography.Title level={2} style={{ marginTop: 0 }}>
            {t('admin.roles.title')}
          </Typography.Title>
          <Typography.Paragraph type="secondary">{t('roles.intro')}</Typography.Paragraph>
        </div>
        <Flex gap={8}>
          <Button
            size="large"
            icon={<ReloadOutlined aria-hidden />}
            aria-label={t('common.retry')}
            loading={list.isFetching && !list.isLoading}
            onClick={() => void list.refetch()}
          />
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined aria-hidden />}
            onClick={() => setDrawer({})}
          >
            {t('roles.add')}
          </Button>
        </Flex>
      </Flex>
      <Alert type="info" showIcon title={t('roles.note.delay')} style={{ marginBottom: 16 }} />

      <ResponsiveList<RoleAdmin>
        rows={list.data}
        columns={columns}
        loading={list.isLoading}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        emptyText={t('roles.empty')}
        emptyHint={t('roles.empty.hint')}
        emptyAction={{
          label: t('roles.add'),
          icon: <PlusOutlined />,
          onClick: () => setDrawer({}),
        }}
        renderCard={(r) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="start" gap={8}>
              <div style={{ minWidth: 0 }}>
                <strong>{r.name}</strong>
                <div>
                  <Typography.Text type="secondary">{r.code}</Typography.Text>
                </div>
              </div>
              {tags(r)}
            </Flex>
            {r.description && <Typography.Text type="secondary">{r.description}</Typography.Text>}
            <Typography.Text>
              {t('roles.card.counts', { users: r.userCount, perms: r.permissions.length })}
            </Typography.Text>
            {renderActions(r)}
          </Flex>
        )}
      />

      <RoleDrawer
        open={drawer !== null}
        role={drawer?.role}
        held={held}
        onClose={() => setDrawer(null)}
        onCreated={(r) => void messageApi.success(t('roles.created', { name: r.name }))}
        onUpdated={(r) => void messageApi.success(t('roles.updated', { name: r.name }))}
      />
    </div>
  );
}
