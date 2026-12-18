/**
 * @file features/admin7/ApprovalPoliciesTab.tsx
 * @module web/features/admin7
 *
 * Config Studio "Approval policies" tab (ROADMAP Step 5, SYSTEM_DESIGN §5.7): the tenant's policies
 * with mode, steps in plain language, what happens after the last timeout, the visitor types that
 * use each one and an on / off switch (asks first). "New policy" and "Edit" open the
 * {@link PolicyEditorDrawer}; "Versions" lists published versions and can load an older one into the
 * editor as the starting point (publishing is always a NEW version, never an overwrite).
 * Table on a desktop, cards on a phone. Governing permission: config.manage (route + API).
 * Data: `GET /admin/approval-policies`, `GET .../:id/versions`, `POST .../:id/status`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Flex,
  List,
  Popconfirm,
  Skeleton,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { ApprovalPolicy, ApprovalPolicyVersion } from '@entrygate/shared';
import { useApprovalPolicies, usePolicyVersions, useSetPolicyStatus } from '@/api/admin7';
import { useAdminUsers } from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useRoleList } from '@/api/orgAdmin';
import { useCan } from '@/auth/authContext';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { formatDateTime } from '@/lib/format';
import { useDrawerWidth } from '@/lib/useMediaQuery';
import { approverText } from './approverText';
import { PolicyEditorDrawer } from './PolicyEditorDrawer';

/** Editor state: closed, new, or editing (optionally starting from an older version). */
type EditorState = { policy?: ApprovalPolicy; startFrom?: unknown } | null;

/** Versions drawer of one policy. */
function VersionsDrawer({
  policy,
  onClose,
  onUse,
}: {
  policy: ApprovalPolicy | null;
  onClose: () => void;
  onUse: (policy: ApprovalPolicy, version: ApprovalPolicyVersion) => void;
}) {
  const t = useLabels();
  const width = useDrawerWidth(520);
  const query = usePolicyVersions(policy?.id ?? null);
  return (
    <Drawer
      open={policy !== null}
      onClose={onClose}
      size={width}
      destroyOnHidden
      title={policy ? t('a7.policy.versionsTitle', { name: policy.name }) : ''}
    >
      <Typography.Paragraph type="secondary">{t('a7.policy.versionsHelp')}</Typography.Paragraph>
      {query.isLoading && <Skeleton active />}
      {query.isError && <Alert type="error" showIcon title={t(errorLabelKey(query.error))} />}
      <List
        dataSource={query.data ?? []}
        renderItem={(v) => {
          const steps = (v.definition as { steps?: unknown[] } | null)?.steps?.length ?? 0;
          return (
            <List.Item
              key={v.version}
              actions={
                policy && v.version !== policy.version
                  ? [
                      <Button key="use" onClick={() => onUse(policy, v)}>
                        {t('a7.policy.useVersion')}
                      </Button>,
                    ]
                  : []
              }
            >
              <List.Item.Meta
                title={
                  <Flex gap={8} align="center">
                    {t('a7.policy.version', { n: v.version })}
                    {policy && v.version === policy.version && (
                      <Tag color="green">{t('studio.versions.current')}</Tag>
                    )}
                  </Flex>
                }
                description={`${formatDateTime(v.at)} · ${v.changedByName ?? '-'} · ${t('a7.policy.stepCount', { n: steps })}`}
              />
            </List.Item>
          );
        }}
      />
    </Drawer>
  );
}

/** The approval policies tab. */
export default function ApprovalPoliciesTab() {
  const t = useLabels();
  const query = useApprovalPolicies();
  const setStatus = useSetPolicyStatus();
  const canReadPeople = useCan('user.manage');
  const roles = useRoleList(canReadPeople);
  const users = useAdminUsers({}, canReadPeople);
  const [editor, setEditor] = useState<EditorState>(null);
  const [versionsOf, setVersionsOf] = useState<ApprovalPolicy | null>(null);
  const [messageApi, holder] = message.useMessage();
  const [statusError, setStatusError] = useState<unknown>(null);
  const choices = { roles: roles.data, users: users.data };

  const stepsText = (p: ApprovalPolicy) =>
    p.definition.steps
      .map((s) =>
        s.approvers.map((a) => approverText(a, t, choices)).join(` ${t('a7.policy.or')} `),
      )
      .join('  →  ');

  const toggle = (p: ApprovalPolicy, isActive: boolean) => {
    setStatusError(null);
    setStatus.mutate(
      { id: p.id, isActive },
      {
        onSuccess: () =>
          void messageApi.success(t(isActive ? 'a7.policy.activated' : 'a7.policy.deactivated')),
        onError: setStatusError,
      },
    );
  };

  /** On / off switch; turning OFF asks first because new visits stop using the policy. */
  const statusSwitch = (p: ApprovalPolicy) => (
    <Popconfirm
      title={t(p.isActive ? 'a7.policy.confirmOff' : 'a7.policy.confirmOn', { name: p.name })}
      description={p.isActive ? t('a7.policy.confirmOffHelp') : undefined}
      okText={t('a7.confirm')}
      cancelText={t('common.cancel')}
      onConfirm={() => toggle(p, !p.isActive)}
    >
      <Switch
        checked={p.isActive}
        loading={setStatus.isPending && setStatus.variables?.id === p.id}
        aria-label={`${p.name}: ${t(p.isActive ? 'a7.status.active' : 'a7.status.inactive')}`}
        checkedChildren={t('a7.status.active')}
        unCheckedChildren={t('a7.status.inactive')}
      />
    </Popconfirm>
  );

  const rowActions = (p: ApprovalPolicy) => (
    <Flex gap={8} wrap>
      <Button onClick={() => setEditor({ policy: p })}>{t('a7.edit')}</Button>
      <Button onClick={() => setVersionsOf(p)}>{t('studio.versions')}</Button>
    </Flex>
  );

  return (
    <div>
      {holder}
      <Flex justify="space-between" align="flex-start" wrap gap={12} style={{ marginBottom: 12 }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0, maxWidth: 720 }}>
          {t('a7.policy.listIntro')}
        </Typography.Paragraph>
        <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setEditor({})}>
          {t('a7.policy.new')}
        </Button>
      </Flex>
      {statusError !== null && (
        <Alert
          type="error"
          showIcon
          closable
          style={{ marginBottom: 12 }}
          title={t(errorLabelKey(statusError))}
          onClose={() => setStatusError(null)}
        />
      )}
      <ResponsiveList<ApprovalPolicy>
        rows={query.isLoading ? undefined : (query.data ?? [])}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('a7.policy.empty')}
        emptyHint={t('a7.policy.emptyHint')}
        emptyAction={{
          label: t('a7.policy.new'),
          onClick: () => setEditor({}),
          icon: <PlusOutlined />,
        }}
        scrollX={1000}
        columns={[
          {
            title: t('a7.policy.name'),
            render: (_, p) => (
              <Flex vertical gap={2}>
                <strong>{p.name}</strong>
                <Typography.Text type="secondary">
                  {t('a7.policy.version', { n: p.version })} · {t('a7.policy.priority')}:{' '}
                  {p.priority}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t('a7.policy.mode'),
            width: 160,
            render: (_, p) => t(`a7.mode.${p.definition.mode}` as LabelKey),
          },
          { title: t('a7.policy.steps'), render: (_, p) => stepsText(p) },
          {
            title: t('a7.policy.final'),
            width: 200,
            render: (_, p) => t(`a7.final.${p.onFinalTimeout}` as LabelKey),
          },
          {
            title: t('a7.policy.types'),
            width: 180,
            render: (_, p) =>
              p.visitorTypes.length === 0 ? (
                <Typography.Text type="secondary">{t('a7.policy.noTypes')}</Typography.Text>
              ) : (
                <Flex gap={4} wrap>
                  {p.visitorTypes.map((x) => (
                    <Tag key={x.id}>{x.name}</Tag>
                  ))}
                </Flex>
              ),
          },
          { title: t('a7.col.status'), width: 130, render: (_, p) => statusSwitch(p) },
          { title: '', width: 210, render: (_, p) => rowActions(p) },
        ]}
        renderCard={(p) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="center" gap={8}>
              <strong>{p.name}</strong>
              {statusSwitch(p)}
            </Flex>
            <Typography.Text type="secondary">
              {t(`a7.mode.${p.definition.mode}` as LabelKey)} ·{' '}
              {t('a7.policy.version', { n: p.version })}
            </Typography.Text>
            <span>{stepsText(p)}</span>
            <Typography.Text type="secondary">
              {t(`a7.final.${p.onFinalTimeout}` as LabelKey)}
            </Typography.Text>
            {p.visitorTypes.length > 0 && (
              <Flex gap={4} wrap>
                {p.visitorTypes.map((x) => (
                  <Tag key={x.id}>{x.name}</Tag>
                ))}
              </Flex>
            )}
            {rowActions(p)}
          </Flex>
        )}
      />

      {editor !== null && (
        <PolicyEditorDrawer
          open
          {...(editor.policy ? { policy: editor.policy } : {})}
          {...(editor.startFrom !== undefined ? { startFrom: editor.startFrom } : {})}
          onClose={() => setEditor(null)}
          onSaved={(saved) =>
            void messageApi.success(t('a7.policy.saved', { name: saved.name, n: saved.version }))
          }
        />
      )}
      <VersionsDrawer
        policy={versionsOf}
        onClose={() => setVersionsOf(null)}
        onUse={(policy, version) => {
          setVersionsOf(null);
          setEditor({ policy, startFrom: version.definition });
        }}
      />
    </div>
  );
}
