/**
 * @file features/admin7/PolicyEditorDrawer.tsx
 * @module web/features/admin7
 *
 * The approval policy editor (SYSTEM_DESIGN §5.7, ADR-034/037): a drawer to create a policy or to
 * publish a new version of one. The admin sets the name and priority, the mode (ESCALATION: one
 * answer ends it and a timeout asks the next step; SEQUENTIAL: every step must approve), the
 * steps (any-of approvers, optional fallback, minutes before the step times out), what happens
 * after the last timeout (WAIT / GUARD_OVERRIDE / AUTO_APPROVE / AUTO_REJECT), optional "apply
 * when" and "approve automatically if" rules (the shared RuleBuilder, POLICY variables) and the
 * visitor types that use the policy. Saving asks first: a publish creates version + 1 and running
 * chains keep the version they started with. Warns when a ROLE approver's role lacks
 * `approval.decide` (needs `user.manage` to read roles; otherwise no warning is possible).
 * Props: `open`, `policy` (omit to create), `startFrom` (an older version's definition to load as
 * the starting point), `onClose`, `onSaved`. Governing permission: config.manage (the tab).
 */
import { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Flex,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  APPROVAL_CHAIN_MODES,
  APPROVAL_FINAL_TIMEOUT_ACTIONS,
  type ApprovalPolicy,
} from '@entrygate/shared';
import {
  useApprovalPolicies,
  useCreateApprovalPolicy,
  useLinkVisitorTypePolicy,
  usePublishApprovalPolicy,
} from '@/api/admin7';
import { useAdminUsers } from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useRoleList } from '@/api/orgAdmin';
import { useAdminVisitorTypes } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { RuleBuilder } from '@/features/studio/RuleBuilder';
import { useRuleVariables } from '@/features/studio/useRuleVariables';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { useDrawerWidth } from '@/lib/useMediaQuery';
import { ApproverList, ApproverRefField } from './ApproverPicker';
import { approverText } from './approverText';
import {
  MAX_STEPS,
  draftFromPolicy,
  draftToBody,
  emptyDraft,
  newStep,
  rolesThatCannotDecide,
  sameDraft,
  validateDraft,
  type PolicyDraft,
  type StepDraft,
} from './policyModel';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link PolicyEditorDrawer}. */
export interface PolicyEditorDrawerProps {
  open: boolean;
  /** The policy to publish a new version of; omit to create. */
  policy?: ApprovalPolicy;
  /** An older version's definition to load over the policy as the starting point. */
  startFrom?: unknown;
  onClose: () => void;
  /** After a successful save (create or publish, including type links). */
  onSaved: (policy: ApprovalPolicy) => void;
}

/** Drawer shell: the body is mounted only while open so its state resets for every policy. */
export function PolicyEditorDrawer({
  open,
  policy,
  startFrom,
  onClose,
  onSaved,
}: PolicyEditorDrawerProps) {
  const t = useLabels();
  const width = useDrawerWidth(760);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={width}
      destroyOnHidden
      title={policy ? t('a7.policy.editTitle', { name: policy.name }) : t('a7.policy.newTitle')}
    >
      <PolicyEditorBody policy={policy} startFrom={startFrom} onClose={onClose} onSaved={onSaved} />
    </Drawer>
  );
}

/** The editor form. */
function PolicyEditorBody({
  policy,
  startFrom,
  onClose,
  onSaved,
}: Omit<PolicyEditorDrawerProps, 'open'>) {
  const t = useLabels();
  const canReadPeople = useCan('user.manage');
  const roles = useRoleList(canReadPeople);
  const users = useAdminUsers({}, canReadPeople);
  const types = useAdminVisitorTypes();
  const policies = useApprovalPolicies();
  const create = useCreateApprovalPolicy();
  const publish = usePublishApprovalPolicy();
  const link = useLinkVisitorTypePolicy();

  const initial = useMemo(
    () => (policy ? draftFromPolicy(policy, startFrom) : emptyDraft()),
    [policy, startFrom],
  );
  const [draft, setDraft] = useState<PolicyDraft>(initial);
  const [useWhen, setUseWhen] = useState(initial.when !== null);
  const [useAuto, setUseAuto] = useState(initial.autoApproveIf !== null);
  const originalTypeIds = useMemo(() => policy?.visitorTypes.map((x) => x.id) ?? [], [policy]);
  const [typeIds, setTypeIds] = useState<string[]>(originalTypeIds);
  const [showProblems, setShowProblems] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Saved while a later type link failed: saving again must not create the policy a second time.
  const written = useRef<{ policy: ApprovalPolicy; body: string } | null>(null);

  const typeCodes = (types.data ?? []).map((x) => x.code);
  const variables = useRuleVariables({ context: 'POLICY', typeCodes });
  const choices = { roles: roles.data, users: users.data };
  const problems = validateDraft(draft);
  const cannotDecide = rolesThatCannotDecide(draft, roles.data);
  const typesChanged =
    typeIds.length !== originalTypeIds.length ||
    typeIds.some((id) => !originalTypeIds.includes(id));
  const unchanged =
    policy !== undefined && sameDraft(draft, initial) && !startFrom && !typesChanged;
  const busy = create.isPending || publish.isPending || link.isPending;
  useFormInProgress(!sameDraft(draft, initial) || typesChanged || !!startFrom);

  const patch = (p: Partial<PolicyDraft>) => setDraft((d) => ({ ...d, ...p }));
  const patchStep = (uid: string, p: Partial<StepDraft>) =>
    patch({ steps: draft.steps.map((s) => (s.uid === uid ? { ...s, ...p } : s)) });
  const moveStep = (index: number, delta: -1 | 1) => {
    const next = [...draft.steps];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(index + delta, 0, moved);
    patch({ steps: next });
  };

  /** Names of other policies a selected type is currently linked to (re-linking moves it). */
  const movedFrom = (typeId: string): string | undefined =>
    (policies.data ?? []).find(
      (p) => p.id !== policy?.id && p.visitorTypes.some((x) => x.id === typeId),
    )?.name;

  const trySave = () => {
    setShowProblems(true);
    if (problems.length > 0) return;
    setConfirming(true);
  };

  const save = async () => {
    setError(null);
    try {
      const body = draftToBody(draft);
      const text = JSON.stringify(body);
      let saved = written.current?.policy;
      if (!saved || written.current?.body !== text) {
        const id = policy?.id ?? saved?.id;
        saved = id ? await publish.mutateAsync({ id, body }) : await create.mutateAsync(body);
        written.current = { policy: saved, body: text };
      }
      // Links are separate API calls; do them after the policy exists. Removed types first, so a
      // type moved between policies is never briefly unlinked from both.
      for (const id of originalTypeIds.filter((x) => !typeIds.includes(x))) {
        await link.mutateAsync({ visitorTypeId: id, policyId: null });
      }
      for (const id of typeIds.filter((x) => !originalTypeIds.includes(x))) {
        await link.mutateAsync({ visitorTypeId: id, policyId: saved.id });
      }
      setConfirming(false);
      onSaved(saved);
      onClose();
    } catch (e) {
      setConfirming(false);
      setError(e);
    }
  };

  const stepProblem = (index: number) =>
    showProblems ? problems.filter((p) => p.step === index) : [];
  const generalProblems = showProblems ? problems.filter((p) => p.step === undefined) : [];

  return (
    <Flex vertical gap={20}>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('a7.policy.intro')}
      </Typography.Paragraph>

      {startFrom !== undefined && <Alert type="info" showIcon title={t('a7.policy.fromVersion')} />}
      {error !== null && <Alert type="error" showIcon title={t(errorLabelKey(error))} />}
      {showProblems && problems.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('a7.policy.fixFirst')}
          description={
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {problems.map((p, i) => (
                // The list is rebuilt on every render and never reordered.
                <li key={`${p.key}-${p.step ?? 'x'}-${i}`}>
                  {p.step !== undefined ? `${t('a7.policy.step', { n: p.step + 1 })}: ` : ''}
                  {t(p.key)}
                </li>
              ))}
            </ul>
          }
        />
      )}

      <Flex gap={12} wrap>
        <label style={{ flex: '3 1 240px' }}>
          <Typography.Text strong>{t('a7.policy.name')}</Typography.Text>
          <Input
            size="large"
            maxLength={80}
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
            status={
              generalProblems.some((p) => p.key.startsWith('a7.policy.err.name'))
                ? 'error'
                : undefined
            }
          />
        </label>
        <label style={{ flex: '1 1 140px' }}>
          <Typography.Text strong>{t('a7.policy.priority')}</Typography.Text>
          <InputNumber
            size="large"
            min={0}
            max={10000}
            style={{ width: '100%' }}
            value={draft.priority}
            onChange={(v) => patch({ priority: v ?? 0 })}
          />
        </label>
      </Flex>
      <Typography.Text type="secondary" style={{ marginTop: -12 }}>
        {t('a7.policy.priorityHelp')}
      </Typography.Text>

      <div>
        <Typography.Text strong>{t('a7.policy.mode')}</Typography.Text>
        <Radio.Group
          style={{ display: 'block', marginTop: 6 }}
          value={draft.mode}
          onChange={(e) => patch({ mode: e.target.value as PolicyDraft['mode'] })}
        >
          <Flex vertical gap={8}>
            {APPROVAL_CHAIN_MODES.map((m) => (
              <Radio key={m} value={m} style={{ alignItems: 'flex-start' }}>
                <strong>{t(`a7.mode.${m}` as LabelKey)}</strong>
                <br />
                <Typography.Text type="secondary">
                  {t(`a7.mode.${m}.help` as LabelKey)}
                </Typography.Text>
              </Radio>
            ))}
          </Flex>
        </Radio.Group>
      </div>

      <div>
        <Typography.Text strong>{t('a7.policy.steps')}</Typography.Text>
        <Flex vertical gap={12} style={{ marginTop: 6 }}>
          {draft.steps.map((s, i) => (
            <Card
              key={s.uid}
              size="small"
              title={
                <Flex gap={8} align="center">
                  <Tag color="blue">{i + 1}</Tag>
                  {t('a7.policy.step', { n: i + 1 })}
                </Flex>
              }
              extra={
                <Flex gap={4}>
                  <Button
                    icon={<ArrowUpOutlined />}
                    aria-label={t('a7.policy.moveUp')}
                    disabled={i === 0}
                    onClick={() => moveStep(i, -1)}
                  />
                  <Button
                    icon={<ArrowDownOutlined />}
                    aria-label={t('a7.policy.moveDown')}
                    disabled={i === draft.steps.length - 1}
                    onClick={() => moveStep(i, 1)}
                  />
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={t('a7.policy.removeStep')}
                    disabled={draft.steps.length === 1}
                    onClick={() => patch({ steps: draft.steps.filter((x) => x.uid !== s.uid) })}
                  />
                </Flex>
              }
            >
              <Flex vertical gap={12}>
                <div>
                  <Typography.Text>{t('a7.policy.anyOne')}</Typography.Text>
                  <div style={{ marginTop: 6 }}>
                    <ApproverList
                      value={s.approvers}
                      ariaLabel={t('a7.policy.approver')}
                      {...choices}
                      onChange={(approvers) => patchStep(s.uid, { approvers })}
                    />
                  </div>
                </div>
                <Flex gap={12} wrap align="flex-end">
                  <label>
                    <Typography.Text>{t('a7.policy.timeout')}</Typography.Text>
                    <br />
                    <InputNumber
                      size="large"
                      min={1}
                      max={1440}
                      inputMode="numeric"
                      suffix={t('a7.policy.minutes')}
                      value={s.timeoutMinutes}
                      onChange={(v) => patchStep(s.uid, { timeoutMinutes: v })}
                    />
                  </label>
                  <Flex gap={8} align="center">
                    <Switch
                      checked={s.fallback !== null}
                      aria-label={t('a7.policy.useFallback')}
                      onChange={(on) => patchStep(s.uid, { fallback: on ? 'HOST_MANAGER' : null })}
                    />
                    <span>{t('a7.policy.useFallback')}</span>
                  </Flex>
                </Flex>
                {s.fallback !== null && (
                  <div>
                    <Typography.Text type="secondary">
                      {t('a7.policy.fallbackHelp')}
                    </Typography.Text>
                    <div style={{ marginTop: 6 }}>
                      <ApproverRefField
                        value={s.fallback}
                        ariaLabel={t('a7.policy.fallback')}
                        {...choices}
                        onChange={(fallback) => patchStep(s.uid, { fallback })}
                      />
                    </div>
                  </div>
                )}
                {stepProblem(i).map((p) => (
                  <Typography.Text key={p.key} type="danger">
                    {t(p.key)}
                  </Typography.Text>
                ))}
              </Flex>
            </Card>
          ))}
          {draft.steps.length < MAX_STEPS && (
            <Button
              icon={<PlusOutlined />}
              size="large"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => patch({ steps: [...draft.steps, newStep(['HOST_MANAGER'])] })}
            >
              {t('a7.policy.addStep')}
            </Button>
          )}
        </Flex>
      </div>

      {cannotDecide.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('a7.policy.roleWarning', { roles: cannotDecide.join(', ') })}
          description={t('a7.policy.roleWarningHelp')}
        />
      )}
      {!canReadPeople &&
        draft.steps.some((s) => s.approvers.some((a) => a.startsWith('ROLE:'))) && (
          <Typography.Text type="secondary">{t('a7.policy.noRoleCheck')}</Typography.Text>
        )}

      <div>
        <Typography.Text strong>{t('a7.policy.final')}</Typography.Text>
        <Select
          size="large"
          style={{ width: '100%', marginTop: 6 }}
          aria-label={t('a7.policy.final')}
          value={draft.onFinalTimeout}
          onChange={(v) => patch({ onFinalTimeout: v })}
          options={APPROVAL_FINAL_TIMEOUT_ACTIONS.map((a) => ({
            value: a,
            label: t(`a7.final.${a}` as LabelKey),
          }))}
        />
        <Typography.Text type="secondary">
          {t(`a7.final.${draft.onFinalTimeout}.help` as LabelKey)}
        </Typography.Text>
        {draft.onFinalTimeout === 'AUTO_APPROVE' && (
          <Alert
            style={{ marginTop: 8 }}
            type="warning"
            showIcon
            title={t('a7.final.autoApproveWarn')}
          />
        )}
      </div>

      <Card size="small" title={t('a7.policy.whenTitle')}>
        <Flex vertical gap={12}>
          <Flex gap={8} align="center">
            <Switch
              checked={useWhen}
              aria-label={t('a7.policy.whenSwitch')}
              onChange={(on) => {
                setUseWhen(on);
                if (!on) patch({ when: null });
              }}
            />
            <span>{t('a7.policy.whenSwitch')}</span>
          </Flex>
          <Typography.Text type="secondary">
            {useWhen ? t('a7.policy.whenOn') : t('a7.policy.whenOff')}
          </Typography.Text>
          {useWhen && (
            <RuleBuilder
              context="POLICY"
              variables={variables}
              value={draft.when ?? undefined}
              onChange={(rule) => patch({ when: rule ?? null })}
            />
          )}
        </Flex>
      </Card>

      <Card size="small" title={t('a7.policy.autoTitle')}>
        <Flex vertical gap={12}>
          <Flex gap={8} align="center">
            <Switch
              checked={useAuto}
              aria-label={t('a7.policy.autoSwitch')}
              onChange={(on) => {
                setUseAuto(on);
                if (!on) patch({ autoApproveIf: null });
              }}
            />
            <span>{t('a7.policy.autoSwitch')}</span>
          </Flex>
          <Typography.Text type="secondary">{t('a7.policy.autoHelp')}</Typography.Text>
          {useAuto && (
            <RuleBuilder
              context="POLICY"
              variables={variables}
              value={draft.autoApproveIf ?? undefined}
              onChange={(rule) => patch({ autoApproveIf: rule ?? null })}
            />
          )}
        </Flex>
      </Card>

      <div>
        <Typography.Text strong>{t('a7.policy.types')}</Typography.Text>
        <Select
          mode="multiple"
          size="large"
          style={{ width: '100%', marginTop: 6 }}
          aria-label={t('a7.policy.types')}
          placeholder={t('a7.policy.typesPlaceholder')}
          value={typeIds}
          onChange={setTypeIds}
          loading={types.isLoading}
          options={(types.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
        />
        <Typography.Text type="secondary">{t('a7.policy.typesHelp')}</Typography.Text>
        {typeIds
          .filter((id) => !originalTypeIds.includes(id) && movedFrom(id))
          .map((id) => (
            <Typography.Paragraph key={id} type="warning" style={{ margin: '4px 0 0' }}>
              {t('a7.policy.typeMoves', {
                type: types.data?.find((x) => x.id === id)?.name ?? '',
                from: movedFrom(id) ?? '',
              })}
            </Typography.Paragraph>
          ))}
      </div>

      <Flex
        gap={8}
        wrap
        justify="flex-end"
        style={{ position: 'sticky', bottom: 0, paddingBlock: 8 }}
      >
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" disabled={unchanged} loading={busy} onClick={trySave}>
          {policy ? t('a7.policy.publish', { n: policy.version + 1 }) : t('a7.policy.createBtn')}
        </Button>
      </Flex>

      <Modal
        open={confirming}
        title={
          policy
            ? t('a7.policy.confirmPublishTitle', { n: policy.version + 1 })
            : t('a7.policy.confirmCreateTitle')
        }
        okText={
          policy ? t('a7.policy.publish', { n: policy.version + 1 }) : t('a7.policy.createBtn')
        }
        cancelText={t('common.cancel')}
        confirmLoading={busy}
        onOk={() => void save()}
        onCancel={() => setConfirming(false)}
      >
        <Typography.Paragraph>
          {policy ? t('a7.policy.confirmPublish') : t('a7.policy.confirmCreate')}
        </Typography.Paragraph>
        <ol style={{ paddingInlineStart: 18 }}>
          {draft.steps.map((s) => (
            <li key={s.uid}>
              {s.approvers.map((a) => approverText(a, t, choices)).join(` ${t('a7.policy.or')} `)} (
              {t('a7.policy.minutesShort', { n: s.timeoutMinutes ?? 0 })})
            </li>
          ))}
        </ol>
        <Typography.Text type="secondary">
          {t(`a7.final.${draft.onFinalTimeout}` as LabelKey)}
        </Typography.Text>
      </Modal>
    </Flex>
  );
}
