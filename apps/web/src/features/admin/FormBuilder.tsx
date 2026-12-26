/**
 * @file features/admin/FormBuilder.tsx
 * @module web/features/admin
 *
 * The Form builder (DEMO_PLAN scene 1, ROADMAP step 3): edit the extra fields of a visitor type's
 * check-in form. Add, remove and reorder fields (up/down buttons), set label, type, required,
 * dropdown options, the "ID number" sensitivity and a SHOW-IF rule per field (rule builder with a
 * "test rule" panel), edit the consent text and see a live preview rendered by the same
 * `DynamicForm` the guard uses (hidden fields really hide).
 *
 * Draft / publish (`/admin/forms/:visitorTypeId`): "Save draft" keeps work in progress without
 * changing what guards see; "Publish new version" saves the draft if needed and publishes it as
 * the next immutable version (audited CONFIG.FORM_PUBLISHED); "Discard draft" returns to the
 * published form; "Versions" lists every version and can load one as the new draft. Old visits
 * keep the version they were captured with. Governing permission: config.manage (route).
 * Props: `type` (the visitor type with its published form). On a phone the editor and the live
 * preview are two tabs instead of two columns.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Drawer,
  Flex,
  Input,
  Modal,
  Row,
  Select,
  Skeleton,
  Switch,
  Tabs,
  Tag,
  Typography,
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
  FORM_FIELD_TYPES,
  type FormAdmin,
  type FormDefinition,
  type VisitorType,
} from '@entrygate/shared';
import {
  useDiscardFormDraft,
  useFormAdmin,
  useFormVersions,
  usePublishFormDraft,
  useSaveFormDraft,
} from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { DynamicForm } from '@/components/DynamicForm';
import { ErrorState } from '@/components/ErrorState';
import { RuleBuilder } from '@/features/studio/RuleBuilder';
import { summarizeRule } from '@/features/studio/ruleModel';
import { useRuleVariables } from '@/features/studio/useRuleVariables';
import type { LabelKey } from '@/i18n/en';
import { initialCustomData } from '@/lib/customData';
import { formatDateTime } from '@/lib/format';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { useFormInProgress } from '@/pwa/busy';
import {
  addRow,
  buildPublishPayload,
  moveRow,
  removeRow,
  toRows,
  updateRow,
  validateBuilder,
} from './formBuilderModel';

/** Props of {@link FormBuilder}. */
export interface FormBuilderProps {
  type: VisitorType;
  /**
   * Called after a successful publish. The parent shows the toast: this component is remounted
   * (its `key` includes the version) as soon as the new version arrives, which would unmount a
   * message holder rendered here before the toast became visible.
   */
  onPublished?: (version: number) => void;
}

/** The comparable form of a definition (what would be sent to the API). */
function payloadOf(definition: FormDefinition): string {
  return JSON.stringify(buildPublishPayload(toRows(definition), definition.consentText).definition);
}

/** Loads the form admin view, then renders the editor. */
export function FormBuilder({ type, onPublished }: FormBuilderProps) {
  const query = useFormAdmin(type.id);
  // Only without data: a failed background refetch must not unmount the editor.
  if (query.isError && !query.data) {
    return (
      <ErrorState
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!query.data) return <Skeleton active paragraph={{ rows: 6 }} />;
  return (
    <FormEditor
      key={`${type.id}-${query.data.published.version}`}
      type={type}
      admin={query.data}
      {...(onPublished ? { onPublished } : {})}
    />
  );
}

/** The editor proper. Remount (key) when the published version changes. */
function FormEditor({
  type,
  admin,
  onPublished,
}: {
  type: VisitorType;
  admin: FormAdmin;
  onPublished?: (version: number) => void;
}) {
  const t = useLabels();
  const mobile = useIsMobile();
  const saveDraft = useSaveFormDraft(type.id);
  const discard = useDiscardFormDraft(type.id);
  const publish = usePublishFormDraft(type.id);
  const startDefinition = admin.draft?.definition ?? admin.published.definition;
  const [rows, setRows] = useState(() => toRows(startDefinition));
  const [consent, setConsent] = useState(startDefinition.consentText);
  const [previewValue, setPreviewValue] = useState<Record<string, unknown>>({});
  const [ruleFor, setRuleFor] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const versions = useFormVersions(type.id, showVersions);
  const validation = useMemo(() => validateBuilder(rows, consent), [rows, consent]);
  const ruleRow = rows.find((r) => r.uid === ruleFor);
  const otherFields = useMemo(
    () => rows.filter((r) => r.uid !== ruleFor).map((r) => r.field),
    [rows, ruleFor],
  );
  const variables = useRuleVariables({
    context: 'FORM',
    fields: otherFields,
    typeCodes: [type.code],
  });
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

  const current = JSON.stringify(buildPublishPayload(rows, consent).definition);
  const differsFromPublished = current !== payloadOf(admin.published.definition);
  const differsFromDraft =
    current !== payloadOf(startDefinition) || (!admin.draft && differsFromPublished);
  const hasDraft = admin.draft !== null;
  useFormInProgress(differsFromDraft);

  const livePreview = useMemo(
    () => ({
      // Labels that are still empty make the schema fail; preview what is valid so far.
      fields: rows
        .filter(
          (r) =>
            r.field.label.trim() &&
            (r.field.type !== 'select' || (r.field.options?.length ?? 0) > 0),
        )
        .flatMap((r) => buildPublishPayload([r], consent).definition.fields),
      consentText: consent || ' ',
    }),
    [rows, consent],
  );

  const doSaveDraft = () => {
    if (!validation.ok) return;
    saveDraft.mutate(validation.definition);
  };
  const doPublish = async () => {
    if (!validation.ok) return;
    try {
      if (differsFromDraft || !hasDraft) await saveDraft.mutateAsync(validation.definition);
      const updated = await publish.mutateAsync();
      onPublished?.(updated.published.version);
      setPreviewValue({});
    } catch {
      /* the mutation's error is shown below */
    }
  };
  const error = saveDraft.error ?? publish.error ?? discard.error;

  const editor = (
    <Flex vertical gap={12}>
      {rows.map((row, i) => (
        <Card key={row.uid} size="small" styles={{ body: { padding: 12 } }}>
          <Flex gap={8} wrap align="center">
            <Input
              style={{ flex: '2 1 200px' }}
              value={row.field.label}
              placeholder={t('builder.label')}
              aria-label={t('builder.label')}
              onChange={(e) => setRows((r) => updateRow(r, row.uid, { label: e.target.value }))}
            />
            <Select
              style={{ flex: '1 1 140px' }}
              value={row.field.type}
              aria-label={t('builder.type')}
              options={FORM_FIELD_TYPES.map((ft) => ({
                value: ft,
                label: t(`field.${ft}` as 'field.text'),
              }))}
              onChange={(v) => setRows((r) => updateRow(r, row.uid, { type: v }))}
            />
            <Flex align="center" gap={6}>
              <Switch
                checked={row.field.required}
                aria-label={t('builder.required')}
                onChange={(v) => setRows((r) => updateRow(r, row.uid, { required: v }))}
              />
              <span>{t('builder.required')}</span>
            </Flex>
            <Flex gap={4}>
              <Button
                aria-label={t('builder.up')}
                icon={<ArrowUpOutlined />}
                disabled={i === 0}
                onClick={() => setRows((r) => moveRow(r, row.uid, -1))}
              />
              <Button
                aria-label={t('builder.down')}
                icon={<ArrowDownOutlined />}
                disabled={i === rows.length - 1}
                onClick={() => setRows((r) => moveRow(r, row.uid, 1))}
              />
              <Button
                aria-label={t('builder.remove')}
                danger
                icon={<DeleteOutlined />}
                onClick={() => setRows((r) => removeRow(r, row.uid))}
              />
            </Flex>
          </Flex>
          {row.field.type === 'select' && (
            <Select
              mode="tags"
              style={{ width: '100%', marginTop: 8 }}
              value={row.field.options ?? []}
              placeholder={t('builder.options')}
              aria-label={t('builder.options')}
              tokenSeparators={[',']}
              open={false}
              onChange={(v) => setRows((r) => updateRow(r, row.uid, { options: v }))}
            />
          )}
          {row.field.type === 'text' && (
            <Checkbox
              style={{ marginTop: 8 }}
              checked={row.field.sensitive === 'id_number'}
              onChange={(e) =>
                setRows((r) =>
                  updateRow(r, row.uid, {
                    sensitive: e.target.checked ? 'id_number' : undefined,
                  }),
                )
              }
            >
              {t('builder.sensitive')}
            </Checkbox>
          )}
          <Flex gap={8} wrap align="center" style={{ marginTop: 8 }}>
            <Button size="small" icon={<BranchesOutlined />} onClick={() => setRuleFor(row.uid)}>
              {t('studio.form.showIf')}
            </Button>
            {row.field.showIf !== undefined && row.field.showIf !== null && (
              <Tag color="purple">
                {summarizeRule(
                  row.field.showIf,
                  // Variables of the other fields; a rule on a field this one cannot see reads as custom.
                  [
                    ...rows
                      .filter((x) => x.uid !== row.uid)
                      .map((x) => ({
                        name: `form.${x.field.key}`,
                        label: x.field.label || x.field.key,
                        kind:
                          x.field.type === 'boolean'
                            ? ('boolean' as const)
                            : x.field.type === 'number'
                              ? ('number' as const)
                              : ('text' as const),
                      })),
                    ...variables.filter((v) => v.name.startsWith('visit.')),
                  ],
                  words,
                )}
              </Tag>
            )}
          </Flex>
          <Typography.Text
            type="secondary"
            style={{ display: 'block', marginTop: 6, fontSize: 12 }}
          >
            {t('builder.key')}:{' '}
            {row.isNew ? (
              <Input
                size="small"
                style={{ width: 200 }}
                value={row.field.key}
                aria-label={t('builder.key')}
                onChange={(e) => setRows((r) => updateRow(r, row.uid, { key: e.target.value }))}
              />
            ) : (
              <code>{row.field.key}</code>
            )}
          </Typography.Text>
        </Card>
      ))}
      <Button size="large" icon={<PlusOutlined />} onClick={() => setRows((r) => addRow(r))}>
        {t('builder.add')}
      </Button>
      <div>
        <Typography.Text strong>{t('builder.consent')}</Typography.Text>
        <Input.TextArea
          rows={4}
          maxLength={1000}
          value={consent}
          onChange={(e) => setConsent(e.target.value)}
          aria-label={t('builder.consent')}
        />
      </div>
    </Flex>
  );

  const preview = (
    <Card title={t('builder.preview')} style={mobile ? undefined : { position: 'sticky', top: 16 }}>
      {livePreview.fields.length === 0 ? (
        <Typography.Text type="secondary">{t('builder.preview.empty')}</Typography.Text>
      ) : (
        <DynamicForm
          definition={livePreview}
          value={{ ...initialCustomData(livePreview), ...previewValue }}
          onChange={setPreviewValue}
          context={{ visit: { typeCode: type.code } }}
        />
      )}
      <Typography.Paragraph
        type="secondary"
        style={{
          borderTop: '1px solid rgba(128,128,128,.3)',
          paddingTop: 8,
          marginBottom: 0,
        }}
      >
        {consent}
      </Typography.Paragraph>
    </Card>
  );

  return (
    <div>
      <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 12 }}>
        <Flex gap={8} align="center" wrap>
          <Tag color="blue" style={{ fontSize: 14, padding: '2px 10px' }}>
            {t('builder.version', { version: admin.published.version })}
          </Tag>
          {hasDraft && <Tag color="gold">{t('studio.flows.hasDraft')}</Tag>}
          {differsFromPublished && <Tag color="gold">{t('builder.unsaved')}</Tag>}
        </Flex>
        <Flex gap={8} wrap>
          <Button icon={<HistoryOutlined />} onClick={() => setShowVersions(true)}>
            {t('studio.versions')}
          </Button>
          <Button
            size="large"
            loading={saveDraft.isPending}
            disabled={!validation.ok || !differsFromDraft}
            onClick={doSaveDraft}
          >
            {t('studio.saveDraft')}
          </Button>
          {(hasDraft || differsFromPublished) && (
            <Button
              size="large"
              loading={discard.isPending}
              onClick={() => {
                const back = admin.published.definition;
                const reset = () => {
                  setRows(toRows(back));
                  setConsent(back.consentText);
                };
                if (hasDraft) discard.mutate(undefined, { onSuccess: reset });
                else reset();
              }}
            >
              {t('studio.discardDraft')}
            </Button>
          )}
          <Button
            type="primary"
            size="large"
            icon={<CloudUploadOutlined />}
            loading={publish.isPending}
            disabled={!validation.ok || (!differsFromPublished && !hasDraft)}
            onClick={() => void doPublish()}
          >
            {t('builder.publish')}
          </Button>
        </Flex>
      </Flex>
      <Alert type="info" showIcon title={t('builder.versionNote')} style={{ marginBottom: 12 }} />
      {error && (
        <Alert type="error" showIcon title={t(errorLabelKey(error))} style={{ marginBottom: 12 }} />
      )}
      {!validation.ok && differsFromPublished && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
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

      {mobile ? (
        <Tabs
          items={[
            { key: 'edit', label: t('builder.tab.edit'), children: editor },
            { key: 'preview', label: t('builder.preview'), children: preview },
          ]}
        />
      ) : (
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={14}>
            {editor}
          </Col>
          <Col xs={24} xl={10}>
            {preview}
          </Col>
        </Row>
      )}

      <Modal
        open={ruleFor !== null}
        title={`${t('studio.form.showIf')}: ${ruleRow?.field.label || ruleRow?.field.key || ''}`}
        footer={
          <Button type="primary" onClick={() => setRuleFor(null)}>
            {t('common.close')}
          </Button>
        }
        onCancel={() => setRuleFor(null)}
        width={720}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">{t('studio.form.showIfHint')}</Typography.Paragraph>
        {ruleRow && (
          <RuleBuilder
            context="FORM"
            variables={variables}
            formKeys={otherFields.map((f) => f.key)}
            value={ruleRow.field.showIf}
            onChange={(rule) => setRows((r) => updateRow(r, ruleRow.uid, { showIf: rule }))}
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
            <Card key={v.id} size="small">
              <Flex justify="space-between" align="center" wrap gap={8}>
                <div>
                  <strong>{t('builder.version', { version: v.version })}</strong>{' '}
                  {v.isPublished && <Tag color="green">{t('studio.versions.current')}</Tag>}
                  <div>
                    <Typography.Text type="secondary">
                      {formatDateTime(v.createdAt)}
                      {v.createdByName ? ` - ${v.createdByName}` : ''}
                    </Typography.Text>
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('studio.form.fieldCount', { count: v.definition.fields.length })}
                  </Typography.Text>
                </div>
                {!v.isPublished && (
                  <Button
                    size="small"
                    onClick={() => {
                      setRows(toRows(v.definition));
                      setConsent(v.definition.consentText);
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
