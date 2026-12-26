/**
 * @file features/studio/FlowsTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Check-in flows" tab (SYSTEM_DESIGN §5.6): which steps the guard's check-in asks,
 * in which order, which are required or skippable and under what condition (show-if rule builder).
 * A flow applies to a scope (one gate, one site, one visitor type or everyone; the most specific
 * active flow wins). Edits go to a DRAFT; "Publish" makes the next version live and the guards'
 * `FlowRunner` picks it up on the next check-in (and instantly through the live stream). Also:
 * create, activate / deactivate, version list with "use as draft". The editor tells the truth
 * about each step: MOBILE and REVIEW are fixed, TYPE / FORM / HOST are always asked, OTP and
 * ID_PROOF are not supported by the API yet and are skipped.
 * Governing permission: config.manage (route). Data: `/admin/checkin-flows*`.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Skeleton,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  BranchesOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  HistoryOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_CHECKIN_FLOW,
  type CheckinFlow,
  type CheckinStepId,
  type FlowDefinition,
} from '@entrygate/shared';
import {
  useCreateFlow,
  useDiscardFlowDraft,
  useFlows,
  useFlowVersions,
  usePublishFlow,
  useSaveFlowDraft,
  useSetFlowStatus,
} from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { useSiteTree } from '@/api/orgAdmin';
import { useAdminVisitorTypes } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { useFormInProgress } from '@/pwa/busy';
import {
  addStep,
  addableSteps,
  moveStep,
  removeStep,
  sameFlow,
  stepSupport,
  updateStep,
  validateFlow,
} from './flowModel';
import { RuleBuilder } from './RuleBuilder';
import { summarizeRule } from './ruleModel';
import { useRuleVariables } from './useRuleVariables';

/** Where a flow applies, as tags. */
function ScopeTags({ flow, names }: { flow: CheckinFlow; names: Record<string, string> }) {
  const t = useLabels();
  const tags = [
    flow.visitorTypeId && names[flow.visitorTypeId],
    flow.siteId && names[flow.siteId],
    flow.gateId && names[flow.gateId],
  ].filter((x): x is string => !!x);
  return (
    <Flex gap={4} wrap>
      {tags.length === 0 ? (
        <Tag>{t('studio.flows.everyone')}</Tag>
      ) : (
        tags.map((x) => <Tag key={x}>{x}</Tag>)
      )}
    </Flex>
  );
}

/** Editor of one flow's draft. Remount (key) when another flow or version is selected. */
function FlowEditor({
  flow,
  typeCodes,
  names,
}: {
  flow: CheckinFlow;
  typeCodes: string[];
  names: Record<string, string>;
}) {
  const t = useLabels();
  const [messageApi, holder] = message.useMessage();
  const [def, setDef] = useState<FlowDefinition>(flow.draftDefinition ?? flow.definition);
  const [editing, setEditing] = useState<CheckinStepId | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const saveDraft = useSaveFlowDraft();
  const discard = useDiscardFlowDraft();
  const publish = usePublishFlow();
  const status = useSetFlowStatus();
  const versions = useFlowVersions(flow.id, showVersions);
  const variables = useRuleVariables({ context: 'FLOW', typeCodes });

  const validation = useMemo(() => validateFlow(def), [def]);
  const hasDraft = flow.draftDefinition !== null;
  const differsFromLive = !sameFlow(def, flow.definition);
  const differsFromDraft = !sameFlow(def, flow.draftDefinition ?? flow.definition);
  const adding = addableSteps(def);
  useFormInProgress(differsFromDraft);
  const words = {
    and: t('studio.rule.and'),
    or: t('studio.rule.or'),
    custom: t('studio.rule.custom'),
    always: t('studio.rule.always'),
    comparators: Object.fromEntries(
      [
        'equals',
        'notEquals',
        'greater',
        'greaterEq',
        'less',
        'lessEq',
        'oneOf',
        'isTrue',
        'isFalse',
      ].map((k) => [k, t(`studio.rule.cmp.${k}` as LabelKey)]),
    ),
  };
  const error = saveDraft.error ?? publish.error ?? discard.error ?? status.error;

  const doSave = () => {
    if (!validation.ok) return;
    saveDraft.mutate(
      { id: flow.id, definition: validation.definition },
      { onSuccess: () => void messageApi.success(t('studio.flows.draftSaved')) },
    );
  };
  const doPublish = async () => {
    if (!validation.ok) return;
    try {
      if (differsFromDraft || !hasDraft) {
        await saveDraft.mutateAsync({ id: flow.id, definition: validation.definition });
      }
      const next = await publish.mutateAsync(flow.id);
      void messageApi.success(t('studio.flows.published', { version: next.version }));
    } catch {
      /* the mutation's error is shown below */
    }
  };

  const editingStep = def.steps.find((s) => s.id === editing);

  return (
    <div>
      {holder}
      <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 12 }}>
        <Flex gap={8} align="center" wrap>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {flow.name}
          </Typography.Title>
          <Tag color="blue">{t('builder.version', { version: flow.version })}</Tag>
          {hasDraft && <Tag color="gold">{t('studio.flows.hasDraft')}</Tag>}
          {!flow.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
        </Flex>
        <Flex gap={8} align="center" wrap>
          <Switch
            checked={flow.isActive}
            loading={status.isPending}
            aria-label={t('studio.flows.active')}
            checkedChildren={t('studio.flows.active')}
            unCheckedChildren={t('config.inactive')}
            onChange={(isActive) => status.mutate({ id: flow.id, isActive })}
          />
          <Button icon={<HistoryOutlined />} onClick={() => setShowVersions(true)}>
            {t('studio.versions')}
          </Button>
        </Flex>
      </Flex>
      <ScopeTags flow={flow} names={names} />
      <Alert type="info" showIcon style={{ margin: '12px 0' }} title={t('studio.flows.note')} />

      <Flex vertical gap={8}>
        {def.steps.map((step, i) => {
          const support = stepSupport(step.id);
          return (
            <Card key={step.id} size="small" styles={{ body: { padding: 12 } }}>
              <Flex gap={8} wrap align="center" justify="space-between">
                <Flex gap={8} wrap align="center" style={{ flex: '1 1 240px' }}>
                  <Tag style={{ minWidth: 28, textAlign: 'center' }}>{i + 1}</Tag>
                  <strong>{t(`studio.step.${step.id}` as LabelKey)}</strong>
                  {support === 'fixed' && <Tag>{t('studio.flows.fixed')}</Tag>}
                  {support === 'always' && <Tag>{t('studio.flows.always')}</Tag>}
                  {support === 'unsupported' && (
                    <Tag color="orange">{t('studio.flows.unsupported')}</Tag>
                  )}
                  {step.enabledIf !== undefined && step.enabledIf !== null && (
                    <Tag color="purple" icon={<BranchesOutlined />}>
                      {summarizeRule(step.enabledIf, variables, words)}
                    </Tag>
                  )}
                </Flex>
                <Flex gap={8} wrap align="center">
                  {(support === 'configurable' || support === 'unsupported') && (
                    <>
                      <Flex gap={6} align="center">
                        <Switch
                          size="small"
                          checked={step.required !== false}
                          aria-label={`${t('builder.required')}: ${t(`studio.step.${step.id}` as LabelKey)}`}
                          onChange={(on) => setDef((d) => updateStep(d, step.id, { required: on }))}
                        />
                        <span>{t('builder.required')}</span>
                      </Flex>
                      <Flex gap={6} align="center">
                        <Switch
                          size="small"
                          checked={step.skippable === true}
                          aria-label={`${t('studio.flows.skippable')}: ${t(`studio.step.${step.id}` as LabelKey)}`}
                          onChange={(on) =>
                            setDef((d) => updateStep(d, step.id, { skippable: on }))
                          }
                        />
                        <span>{t('studio.flows.skippable')}</span>
                      </Flex>
                      <Button size="small" onClick={() => setEditing(step.id)}>
                        {t('studio.flows.condition')}
                      </Button>
                    </>
                  )}
                  {support !== 'fixed' && (
                    <>
                      <Button
                        aria-label={t('builder.up')}
                        icon={<ArrowUpOutlined />}
                        disabled={i <= 1}
                        onClick={() => setDef((d) => moveStep(d, step.id, -1))}
                      />
                      <Button
                        aria-label={t('builder.down')}
                        icon={<ArrowDownOutlined />}
                        disabled={i >= def.steps.length - 2}
                        onClick={() => setDef((d) => moveStep(d, step.id, 1))}
                      />
                      <Button
                        danger
                        aria-label={t('builder.remove')}
                        icon={<DeleteOutlined />}
                        onClick={() => setDef((d) => removeStep(d, step.id))}
                      />
                    </>
                  )}
                </Flex>
              </Flex>
            </Card>
          );
        })}
      </Flex>

      {adding.length > 0 && (
        <Select
          size="large"
          style={{ width: '100%', maxWidth: 320, marginTop: 12 }}
          value={null}
          placeholder={t('studio.flows.addStep')}
          aria-label={t('studio.flows.addStep')}
          suffix={<PlusOutlined />}
          options={adding.map((id) => ({ value: id, label: t(`studio.step.${id}` as LabelKey) }))}
          onChange={(id: unknown) => setDef((d) => addStep(d, id as CheckinStepId))}
        />
      )}

      {!validation.ok && (
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          title={t('builder.fix')}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {validation.messages.slice(0, 5).map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          }
        />
      )}
      {error && (
        <Alert style={{ marginTop: 12 }} type="error" showIcon title={t(errorLabelKey(error))} />
      )}

      <Flex gap={8} wrap style={{ marginTop: 16 }}>
        <Button
          type="primary"
          size="large"
          icon={<CloudUploadOutlined />}
          loading={publish.isPending}
          disabled={!validation.ok || (!differsFromLive && !hasDraft)}
          onClick={() => void doPublish()}
        >
          {t('builder.publish')}
        </Button>
        <Button
          size="large"
          loading={saveDraft.isPending}
          disabled={!validation.ok || !differsFromDraft}
          onClick={doSave}
        >
          {t('studio.saveDraft')}
        </Button>
        {(hasDraft || differsFromLive) && (
          <Button
            size="large"
            loading={discard.isPending}
            onClick={() => {
              if (hasDraft) {
                discard.mutate(flow.id, { onSuccess: () => setDef(flow.definition) });
              } else {
                setDef(flow.definition);
              }
            }}
          >
            {t('studio.discardDraft')}
          </Button>
        )}
      </Flex>

      <Modal
        open={editing !== null}
        title={
          editing
            ? `${t('studio.flows.condition')}: ${t(`studio.step.${editing}` as LabelKey)}`
            : ''
        }
        footer={
          <Button type="primary" onClick={() => setEditing(null)}>
            {t('common.close')}
          </Button>
        }
        onCancel={() => setEditing(null)}
        width={720}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          {t('studio.flows.conditionHint')}
        </Typography.Paragraph>
        {editing && (
          <RuleBuilder
            context="FLOW"
            variables={variables}
            value={editingStep?.enabledIf}
            onChange={(rule) => setDef((d) => updateStep(d, editing, { enabledIf: rule }))}
          />
        )}
      </Modal>

      <Drawer
        open={showVersions}
        onClose={() => setShowVersions(false)}
        title={t('studio.versions')}
        size={420}
        destroyOnHidden
      >
        {versions.isLoading && <Skeleton active />}
        {versions.isError && (
          <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />
        )}
        <Flex vertical gap={8}>
          {(versions.data ?? []).map((v) => (
            <Card key={v.version} size="small">
              <Flex justify="space-between" align="center" wrap gap={8}>
                <div>
                  <strong>{t('builder.version', { version: v.version })}</strong>{' '}
                  {v.isCurrent && <Tag color="green">{t('studio.versions.current')}</Tag>}
                  <div>
                    <Typography.Text type="secondary">
                      {formatDateTime(v.publishedAt)}
                      {v.publishedByName ? ` - ${v.publishedByName}` : ''}
                    </Typography.Text>
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {v.definition.steps
                      .map((s) => t(`studio.step.${s.id}` as LabelKey))
                      .join(' > ')}
                  </Typography.Text>
                </div>
                {!v.isCurrent && (
                  <Button
                    size="small"
                    onClick={() => {
                      setDef(v.definition);
                      setShowVersions(false);
                    }}
                  >
                    {t('studio.versions.useAsDraft')}
                  </Button>
                )}
              </Flex>
            </Card>
          ))}
        </Flex>
      </Drawer>
    </div>
  );
}

/** Form of the "New flow" dialog. */
interface NewFlowValues {
  name: string;
  visitorTypeId?: string;
  siteId?: string;
  gateId?: string;
}

/** The flows tab. */
export default function FlowsTab() {
  const t = useLabels();
  const flows = useFlows();
  const types = useAdminVisitorTypes();
  const canOrg = useCan('org.manage');
  const sites = useSiteTree(canOrg);
  const create = useCreateFlow();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm<NewFlowValues>();
  const siteId = Form.useWatch('siteId', form);
  const newName = Form.useWatch('name', form);
  useFormInProgress(creating && !!newName);

  const names = useMemo(() => {
    const map: Record<string, string> = {};
    for (const x of types.data ?? []) map[x.id] = x.name;
    for (const s of sites.data ?? []) {
      map[s.id] = s.name;
      for (const g of s.gates) map[g.id] = `${s.name} / ${g.name}`;
    }
    return map;
  }, [types.data, sites.data]);
  const typeCodes = useMemo(() => (types.data ?? []).map((x) => x.code), [types.data]);

  const items = flows.data ?? [];
  const current =
    items.find((f) => f.id === selectedId) ?? (selectedId === null ? items[0] : undefined);

  const submit = (values: NewFlowValues) =>
    create.mutate(
      {
        name: values.name.trim(),
        visitorTypeId: values.visitorTypeId ?? null,
        siteId: values.siteId ?? null,
        gateId: values.gateId ?? null,
        definition: DEFAULT_CHECKIN_FLOW,
      },
      {
        onSuccess: (flow) => {
          setCreating(false);
          form.resetFields();
          setSelectedId(flow.id);
        },
      },
    );

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('studio.flows.intro')}</Typography.Paragraph>
      {flows.isError && (
        <ErrorState
          error={flows.error}
          retrying={flows.isFetching}
          onRetry={() => void flows.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      {flows.isLoading && <Skeleton active paragraph={{ rows: 6 }} />}
      {flows.data && (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={7}>
            <Flex vertical gap={8}>
              {items.map((f) => (
                <Card
                  key={f.id}
                  size="small"
                  hoverable
                  role="button"
                  tabIndex={0}
                  aria-pressed={current?.id === f.id}
                  onClick={() => setSelectedId(f.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(f.id);
                  }}
                  style={{ outline: current?.id === f.id ? '2px solid #1d4ed8' : undefined }}
                >
                  <Flex justify="space-between" align="center" gap={8}>
                    <strong>{f.name}</strong>
                    <Tag>{`v${f.version}`}</Tag>
                  </Flex>
                  <ScopeTags flow={f} names={names} />
                  {!f.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
                  {f.draftDefinition && <Tag color="gold">{t('studio.flows.hasDraft')}</Tag>}
                </Card>
              ))}
              <Button size="large" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
                {t('studio.flows.new')}
              </Button>
            </Flex>
          </Col>
          <Col xs={24} lg={17}>
            {current ? (
              <Card>
                <FlowEditor
                  key={`${current.id}-${current.version}`}
                  flow={current}
                  typeCodes={typeCodes}
                  names={names}
                />
              </Card>
            ) : (
              <EmptyState
                title={t('studio.flows.empty')}
                description={t('studio.flows.emptyHint')}
                action={{
                  label: t('studio.flows.new'),
                  icon: <PlusOutlined />,
                  onClick: () => setCreating(true),
                }}
              />
            )}
          </Col>
        </Row>
      )}
      <Modal
        open={creating}
        title={t('studio.flows.new')}
        okText={t('studio.create')}
        cancelText={t('common.cancel')}
        confirmLoading={create.isPending}
        onOk={() => form.submit()}
        onCancel={() => {
          setCreating(false);
          create.reset();
        }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={submit} requiredMark={false}>
          <Form.Item
            name="name"
            label={t('studio.flows.name')}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input size="large" maxLength={80} />
          </Form.Item>
          <Typography.Paragraph type="secondary">
            {t('studio.flows.scopeHint')}
          </Typography.Paragraph>
          <Form.Item name="visitorTypeId" label={t('studio.scope.VISITOR_TYPE')}>
            <Select
              allowClear
              size="large"
              placeholder={t('studio.flows.everyone')}
              options={(types.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
            />
          </Form.Item>
          {canOrg && (
            <>
              <Form.Item name="siteId" label={t('studio.scope.SITE')}>
                <Select
                  allowClear
                  size="large"
                  placeholder={t('studio.flows.everyone')}
                  options={(sites.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
                  onChange={() => form.setFieldValue('gateId', undefined)}
                />
              </Form.Item>
              <Form.Item name="gateId" label={t('studio.scope.GATE')}>
                <Select
                  allowClear
                  size="large"
                  disabled={!siteId}
                  placeholder={t('studio.flows.everyone')}
                  options={(sites.data ?? [])
                    .filter((s) => s.id === siteId)
                    .flatMap((s) => s.gates.map((g) => ({ value: g.id, label: g.name })))}
                />
              </Form.Item>
            </>
          )}
        </Form>
        {create.isError && <Alert type="error" showIcon title={t(errorLabelKey(create.error))} />}
      </Modal>
    </div>
  );
}
