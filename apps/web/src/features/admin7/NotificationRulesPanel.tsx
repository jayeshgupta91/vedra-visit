/**
 * @file features/admin7/NotificationRulesPanel.tsx
 * @module web/features/admin7
 *
 * "Rules" part of the Notifications tab (SYSTEM_DESIGN §5.8): who is told about which event and
 * through which escalation ladder. The list shows event, recipient, the ladder in words and an
 * on / off switch (asks first); "New rule" / "Edit" open a drawer where the admin picks the event
 * and recipient, builds the ladder (minutes after the event, then channels or "show Call host to
 * the guard"), the stop condition and quiet hours. Channels the server cannot deliver on are
 * marked "not available yet" but may still be chosen (the router records them as skipped).
 * Saving an edit publishes version + 1 (confirmed first). Governing permission: config.manage.
 * Data: `GET|POST|PUT /admin/notification-rules`, `POST .../:id/status`, `GET /admin/channels`.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Flex,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Switch,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENTS,
  type NotificationRule,
} from '@entrygate/shared';
import {
  useChannels,
  useNotificationRules,
  useSaveNotificationRule,
  useSetRuleStatus,
} from '@/api/admin7';
import { useAdminUsers } from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useRoleList } from '@/api/orgAdmin';
import { useCan } from '@/auth/authContext';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { useDrawerWidth } from '@/lib/useMediaQuery';
import {
  RECIPIENT_KINDS,
  draftFromRule,
  emptyRule,
  formatRecipient,
  newRung,
  parseRecipient,
  ruleToBody,
  validateRule,
  type RecipientKind,
  type RuleDraft,
  type RungDraft,
} from './notifyModel';

/** Plain-language ladder: "At once: Push + In-app → after 5 min: Call host". */
function useLadderText() {
  const t = useLabels();
  return (rule: NotificationRule): string =>
    rule.definition.ladder
      .map((s) => {
        const when =
          s.afterMinutes === 0 ? t('a7.rule.atOnce') : t('a7.rule.afterMin', { n: s.afterMinutes });
        const what = s.action
          ? t('a7.rule.action.SHOW_CALL_HOST_TO_GUARD')
          : (s.channels ?? []).map((c) => t(`a7.channel.${c}` as LabelKey)).join(' + ');
        return `${when}: ${what}`;
      })
      .join('  →  ');
}

/** Props of the rule editor. */
interface RuleEditorProps {
  rule?: NotificationRule;
  availability: Partial<Record<string, boolean>>;
  onClose: () => void;
  onSaved: (rule: NotificationRule) => void;
}

/** The rule editor body (mounted per open, so its state resets). */
function RuleEditor({ rule, availability, onClose, onSaved }: RuleEditorProps) {
  const t = useLabels();
  const save = useSaveNotificationRule();
  const canReadPeople = useCan('user.manage');
  const roles = useRoleList(canReadPeople);
  const users = useAdminUsers({}, canReadPeople);
  const initial = useMemo(() => (rule ? draftFromRule(rule) : emptyRule()), [rule]);
  const [draft, setDraft] = useState<RuleDraft>(initial);
  const [showProblems, setShowProblems] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const problems = validateRule(draft);
  const recipient = parseRecipient(draft.recipient);

  const patch = (p: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...p }));
  const patchRung = (uid: string, p: Partial<RungDraft>) =>
    patch({ ladder: draft.ladder.map((r) => (r.uid === uid ? { ...r, ...p } : r)) });

  const submit = async () => {
    setError(null);
    try {
      const saved = await save.mutateAsync({
        ...(rule ? { id: rule.id } : {}),
        body: ruleToBody(draft),
      });
      setConfirming(false);
      onSaved(saved);
      onClose();
    } catch (e) {
      setConfirming(false);
      setError(e);
    }
  };

  const tryPublish = () => {
    setShowProblems(true);
    if (problems.length === 0) {
      // A new rule needs no confirmation; a new version of a live rule does.
      if (rule) setConfirming(true);
      else void submit();
    }
  };

  const channelOptions = NOTIFICATION_CHANNELS.map((c) => ({
    value: c,
    label:
      availability[c] === false
        ? `${t(`a7.channel.${c}` as LabelKey)} (${t('a7.channel.unavailableShort')})`
        : t(`a7.channel.${c}` as LabelKey),
  }));

  return (
    <Flex vertical gap={20}>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('a7.rule.intro')}
      </Typography.Paragraph>
      {error !== null && <Alert type="error" showIcon title={t(errorLabelKey(error))} />}
      {showProblems && problems.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('a7.policy.fixFirst')}
          description={
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {problems.map((p, i) => (
                <li key={`${p.key}-${p.rung ?? 'x'}-${i}`}>
                  {p.rung !== undefined ? `${t('a7.rule.rung', { n: p.rung + 1 })}: ` : ''}
                  {t(p.key)}
                </li>
              ))}
            </ul>
          }
        />
      )}

      <label>
        <Typography.Text strong>{t('a7.rule.name')}</Typography.Text>
        <Input
          size="large"
          maxLength={80}
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>

      <Flex gap={12} wrap>
        <label style={{ flex: '1 1 240px' }}>
          <Typography.Text strong>{t('a7.rule.event')}</Typography.Text>
          <Select
            size="large"
            style={{ width: '100%' }}
            aria-label={t('a7.rule.event')}
            value={draft.event}
            onChange={(event) => patch({ event })}
            options={NOTIFICATION_EVENTS.map((e) => ({
              value: e,
              label: t(`a7.event.${e}` as LabelKey),
            }))}
          />
        </label>
        <div style={{ flex: '1 1 240px' }}>
          <Typography.Text strong>{t('a7.rule.recipient')}</Typography.Text>
          <Flex gap={8} wrap>
            <Select<RecipientKind>
              size="large"
              style={{ flex: '1 1 170px' }}
              aria-label={t('a7.rule.recipient')}
              value={recipient.kind}
              onChange={(k) => patch({ recipient: formatRecipient(k, '') })}
              options={RECIPIENT_KINDS.map((k) => ({
                value: k,
                label: t(`a7.recipient.${k}` as LabelKey),
              }))}
            />
            {recipient.kind === 'ROLE' &&
              (roles.data ? (
                <Select
                  size="large"
                  style={{ flex: '1 1 170px' }}
                  aria-label={t('a7.recipient.ROLE')}
                  placeholder={t('a7.approver.pickRole')}
                  value={recipient.value || undefined}
                  onChange={(code) => patch({ recipient: formatRecipient('ROLE', code) })}
                  options={roles.data.map((r) => ({ value: r.code, label: r.name }))}
                />
              ) : (
                <Input
                  size="large"
                  style={{ flex: '1 1 170px' }}
                  aria-label={t('a7.recipient.ROLE')}
                  placeholder={t('a7.approver.typeRole')}
                  value={recipient.value}
                  onChange={(e) =>
                    patch({
                      recipient: formatRecipient(
                        'ROLE',
                        e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''),
                      ),
                    })
                  }
                />
              ))}
            {recipient.kind === 'USER' &&
              (users.data ? (
                <Select
                  size="large"
                  style={{ flex: '1 1 170px' }}
                  aria-label={t('a7.recipient.USER')}
                  placeholder={t('a7.approver.pickUser')}
                  value={recipient.value || undefined}
                  onChange={(id) => patch({ recipient: formatRecipient('USER', id) })}
                  options={users.data.map((u) => ({ value: u.id, label: u.name }))}
                />
              ) : (
                <Input
                  size="large"
                  style={{ flex: '1 1 170px' }}
                  aria-label={t('a7.recipient.USER')}
                  placeholder={t('a7.approver.typeUser')}
                  value={recipient.value}
                  onChange={(e) =>
                    patch({ recipient: formatRecipient('USER', e.target.value.trim()) })
                  }
                />
              ))}
          </Flex>
        </div>
      </Flex>

      <div>
        <Typography.Text strong>{t('a7.rule.ladder')}</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '2px 0 8px' }}>
          {t('a7.rule.ladderHelp')}
        </Typography.Paragraph>
        <Flex vertical gap={12}>
          {draft.ladder.map((r, i) => (
            <Card
              key={r.uid}
              size="small"
              title={t('a7.rule.rung', { n: i + 1 })}
              extra={
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={t('a7.rule.removeRung')}
                  disabled={draft.ladder.length === 1}
                  onClick={() => patch({ ladder: draft.ladder.filter((x) => x.uid !== r.uid) })}
                />
              }
            >
              <Flex vertical gap={12}>
                <Flex gap={12} wrap align="flex-end">
                  <label>
                    <Typography.Text>{t('a7.rule.after')}</Typography.Text>
                    <br />
                    <InputNumber
                      size="large"
                      min={0}
                      max={1440}
                      inputMode="numeric"
                      suffix={t('a7.policy.minutes')}
                      value={r.afterMinutes}
                      onChange={(v) => patchRung(r.uid, { afterMinutes: v })}
                    />
                  </label>
                  <Radio.Group
                    optionType="button"
                    value={r.type}
                    onChange={(e) =>
                      patchRung(r.uid, { type: e.target.value as RungDraft['type'] })
                    }
                    options={[
                      { value: 'CHANNELS', label: t('a7.rule.sendVia') },
                      { value: 'ACTION', label: t('a7.rule.doAction') },
                    ]}
                  />
                </Flex>
                {r.type === 'CHANNELS' ? (
                  <>
                    <Select
                      mode="multiple"
                      size="large"
                      aria-label={t('a7.rule.channels')}
                      placeholder={t('a7.rule.channels')}
                      value={r.channels}
                      onChange={(channels) => patchRung(r.uid, { channels })}
                      options={channelOptions}
                    />
                    <Flex gap={8} align="center">
                      <Switch
                        checked={r.skipIfChannelOff}
                        aria-label={t('a7.rule.skipOff')}
                        onChange={(skipIfChannelOff) => patchRung(r.uid, { skipIfChannelOff })}
                      />
                      <span>{t('a7.rule.skipOff')}</span>
                    </Flex>
                  </>
                ) : (
                  <Typography.Text>{t('a7.rule.action.SHOW_CALL_HOST_TO_GUARD')}</Typography.Text>
                )}
              </Flex>
            </Card>
          ))}
          {draft.ladder.length < 10 && (
            <Button
              icon={<PlusOutlined />}
              size="large"
              style={{ alignSelf: 'flex-start' }}
              onClick={() =>
                patch({
                  ladder: [
                    ...draft.ladder,
                    newRung((draft.ladder[draft.ladder.length - 1]?.afterMinutes ?? 0) + 5),
                  ],
                })
              }
            >
              {t('a7.rule.addRung')}
            </Button>
          )}
        </Flex>
      </div>

      <Flex gap={8} align="center">
        <Switch
          checked={draft.stopOnDecision}
          aria-label={t('a7.rule.stop')}
          onChange={(stopOnDecision) => patch({ stopOnDecision })}
        />
        <span>{t('a7.rule.stop')}</span>
      </Flex>

      <Card size="small" title={t('a7.rule.quiet')}>
        <Flex vertical gap={12}>
          <Flex gap={8} align="center">
            <Switch
              checked={draft.quietOn}
              aria-label={t('a7.rule.quietSwitch')}
              onChange={(quietOn) => patch({ quietOn })}
            />
            <span>{t('a7.rule.quietSwitch')}</span>
          </Flex>
          <Typography.Text type="secondary">{t('a7.rule.quietHelp')}</Typography.Text>
          {draft.quietOn && (
            <Flex gap={12} wrap>
              <label>
                <Typography.Text>{t('a7.rule.quietFrom')}</Typography.Text>
                <br />
                <Input
                  size="large"
                  type="time"
                  style={{ width: 150 }}
                  value={draft.quietFrom}
                  onChange={(e) => patch({ quietFrom: e.target.value })}
                />
              </label>
              <label>
                <Typography.Text>{t('a7.rule.quietTo')}</Typography.Text>
                <br />
                <Input
                  size="large"
                  type="time"
                  style={{ width: 150 }}
                  value={draft.quietTo}
                  onChange={(e) => patch({ quietTo: e.target.value })}
                />
              </label>
            </Flex>
          )}
        </Flex>
      </Card>

      <Flex
        gap={8}
        wrap
        justify="flex-end"
        style={{ position: 'sticky', bottom: 0, paddingBlock: 8 }}
      >
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" loading={save.isPending} onClick={tryPublish}>
          {rule ? t('a7.rule.publish', { n: rule.version + 1 }) : t('a7.rule.create')}
        </Button>
      </Flex>

      <Modal
        open={confirming}
        title={rule ? t('a7.rule.confirmTitle', { n: rule.version + 1 }) : ''}
        okText={rule ? t('a7.rule.publish', { n: rule.version + 1 }) : t('a7.rule.create')}
        cancelText={t('common.cancel')}
        confirmLoading={save.isPending}
        onOk={() => void submit()}
        onCancel={() => setConfirming(false)}
      >
        {t('a7.rule.confirmBody')}
      </Modal>
    </Flex>
  );
}

/** The rules panel. */
export function NotificationRulesPanel() {
  const t = useLabels();
  const width = useDrawerWidth(720);
  const query = useNotificationRules();
  const channels = useChannels();
  const setStatus = useSetRuleStatus();
  const ladderText = useLadderText();
  const [editing, setEditing] = useState<{ rule?: NotificationRule } | null>(null);
  const [statusError, setStatusError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();
  const availability: Partial<Record<string, boolean>> = Object.fromEntries(
    (channels.data ?? []).map((c) => [c.channel, c.available]),
  );

  const toggle = (rule: NotificationRule, isActive: boolean) => {
    setStatusError(null);
    setStatus.mutate(
      { id: rule.id, isActive },
      {
        onSuccess: () =>
          void messageApi.success(t(isActive ? 'a7.rule.activated' : 'a7.rule.deactivated')),
        onError: setStatusError,
      },
    );
  };

  const statusSwitch = (rule: NotificationRule) => (
    <Popconfirm
      title={t(rule.isActive ? 'a7.rule.confirmOff' : 'a7.rule.confirmOn', { name: rule.name })}
      okText={t('a7.confirm')}
      cancelText={t('common.cancel')}
      onConfirm={() => toggle(rule, !rule.isActive)}
    >
      <Switch
        checked={rule.isActive}
        loading={setStatus.isPending && setStatus.variables?.id === rule.id}
        aria-label={`${rule.name}: ${t(rule.isActive ? 'a7.status.active' : 'a7.status.inactive')}`}
        checkedChildren={t('a7.status.active')}
        unCheckedChildren={t('a7.status.inactive')}
      />
    </Popconfirm>
  );

  const recipientText = (ref: string) => {
    const { kind, value } = parseRecipient(ref);
    const base = t(`a7.recipient.${kind}` as LabelKey);
    return kind === 'ROLE'
      ? `${base}: ${value}`
      : kind === 'USER'
        ? `${base}: ${value.slice(0, 8)}`
        : base;
  };

  return (
    <div>
      {holder}
      <Flex justify="space-between" align="flex-start" wrap gap={12} style={{ marginBottom: 12 }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0, maxWidth: 720 }}>
          {t('a7.rule.listIntro')}
        </Typography.Paragraph>
        <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setEditing({})}>
          {t('a7.rule.new')}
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
      <ResponsiveList<NotificationRule>
        rows={query.isLoading ? undefined : (query.data ?? [])}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('a7.rule.empty')}
        emptyHint={t('a7.rule.emptyHint')}
        emptyAction={{
          label: t('a7.rule.new'),
          onClick: () => setEditing({}),
          icon: <PlusOutlined />,
        }}
        scrollX={960}
        columns={[
          {
            title: t('a7.rule.name'),
            render: (_, r) => (
              <Flex vertical gap={2}>
                <strong>{r.name}</strong>
                <Typography.Text type="secondary">
                  {t('a7.policy.version', { n: r.version })}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t('a7.rule.event'),
            width: 190,
            render: (_, r) => t(`a7.event.${r.event}` as LabelKey),
          },
          {
            title: t('a7.rule.recipient'),
            width: 190,
            render: (_, r) => recipientText(r.recipient),
          },
          { title: t('a7.rule.ladder'), render: (_, r) => ladderText(r) },
          { title: t('a7.col.status'), width: 130, render: (_, r) => statusSwitch(r) },
          {
            title: '',
            width: 100,
            render: (_, r) => (
              <Button onClick={() => setEditing({ rule: r })}>{t('a7.edit')}</Button>
            ),
          },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="center" gap={8}>
              <strong>{r.name}</strong>
              {statusSwitch(r)}
            </Flex>
            <Typography.Text type="secondary">
              {t(`a7.event.${r.event}` as LabelKey)} → {recipientText(r.recipient)}
            </Typography.Text>
            <span>{ladderText(r)}</span>
            <Button style={{ alignSelf: 'flex-start' }} onClick={() => setEditing({ rule: r })}>
              {t('a7.edit')}
            </Button>
          </Flex>
        )}
      />
      <Drawer
        open={editing !== null}
        onClose={() => setEditing(null)}
        size={width}
        destroyOnHidden
        title={
          editing?.rule ? t('a7.rule.editTitle', { name: editing.rule.name }) : t('a7.rule.new')
        }
      >
        {editing !== null && (
          <RuleEditor
            {...(editing.rule ? { rule: editing.rule } : {})}
            availability={availability}
            onClose={() => setEditing(null)}
            onSaved={(saved) =>
              void messageApi.success(t('a7.rule.saved', { name: saved.name, n: saved.version }))
            }
          />
        )}
      </Drawer>
    </div>
  );
}
