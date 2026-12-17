/**
 * @file features/admin/FormBuilder.tsx
 * @module web/features/admin
 *
 * The Form builder (DEMO_PLAN scene 1): edit the extra fields of a visitor type's check-in form.
 * Add, remove and reorder fields (up/down buttons), set label, type, required, dropdown options
 * and the "ID number" sensitivity, edit the consent text, see a live preview rendered by the same
 * `DynamicForm` the guard uses, and Publish, which creates a NEW form version
 * (`PUT /admin/visitor-types/:id/form`, audited as CONFIG.FORM_PUBLISHED). Old visits keep the
 * version they were captured with. Governing permission: config.manage (route).
 * Props: `type` (the visitor type with its published form).
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Flex,
  Input,
  Row,
  Select,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { FORM_FIELD_TYPES, type VisitorType } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { usePublishForm } from '@/api/visits';
import { DynamicForm } from '@/components/DynamicForm';
import { initialCustomData } from '@/lib/customData';
import { useLabels } from '@/i18n/labels';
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

/** The form builder for one visitor type. Remount (key) when the type or version changes. */
export function FormBuilder({ type, onPublished }: FormBuilderProps) {
  const t = useLabels();
  const publish = usePublishForm();
  const [rows, setRows] = useState(() => toRows(type.form.definition));
  const [consent, setConsent] = useState(type.form.definition.consentText);
  const [previewValue, setPreviewValue] = useState<Record<string, unknown>>({});
  const validation = useMemo(() => validateBuilder(rows, consent), [rows, consent]);
  const dirty =
    JSON.stringify(buildPublishPayload(rows, consent).definition) !==
    JSON.stringify(
      buildPublishPayload(toRows(type.form.definition), type.form.definition.consentText)
        .definition,
    );

  const previewDefinition = validation.ok
    ? validation.definition
    : { fields: [], consentText: consent || ' ' };
  // Labels that are still empty make the schema fail; preview what is valid so far.
  const livePreview = useMemo(
    () => ({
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
  void previewDefinition;

  const doPublish = () => {
    if (!validation.ok) return;
    publish.mutate(
      { id: type.id, definition: validation.definition },
      {
        onSuccess: (updated) => {
          onPublished?.(updated.form.version);
          setPreviewValue({});
        },
      },
    );
  };

  return (
    <div>
      <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 12 }}>
        <Flex gap={8} align="center">
          <Tag color="blue" style={{ fontSize: 14, padding: '2px 10px' }}>
            {t('builder.version', { version: type.form.version })}
          </Tag>
          {dirty && <Tag color="gold">{t('builder.unsaved')}</Tag>}
        </Flex>
        <Button
          type="primary"
          size="large"
          icon={<CloudUploadOutlined />}
          loading={publish.isPending}
          disabled={!validation.ok || !dirty}
          onClick={doPublish}
        >
          {t('builder.publish')}
        </Button>
      </Flex>
      <Alert type="info" showIcon title={t('builder.versionNote')} style={{ marginBottom: 12 }} />
      {publish.isError && (
        <Alert
          type="error"
          showIcon
          title={t(errorLabelKey(publish.error))}
          style={{ marginBottom: 12 }}
        />
      )}
      {!validation.ok && dirty && (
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

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Flex vertical gap={12}>
            {rows.map((row, i) => (
              <Card key={row.uid} size="small" styles={{ body: { padding: 12 } }}>
                <Flex gap={8} wrap align="center">
                  <Input
                    style={{ flex: '2 1 200px' }}
                    value={row.field.label}
                    placeholder={t('builder.label')}
                    aria-label={t('builder.label')}
                    onChange={(e) =>
                      setRows((r) => updateRow(r, row.uid, { label: e.target.value }))
                    }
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
                      onChange={(e) =>
                        setRows((r) => updateRow(r, row.uid, { key: e.target.value }))
                      }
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
        </Col>
        <Col xs={24} xl={10}>
          <Card title={t('builder.preview')} style={{ position: 'sticky', top: 16 }}>
            {livePreview.fields.length === 0 ? (
              <Typography.Text type="secondary">{t('builder.preview.empty')}</Typography.Text>
            ) : (
              <DynamicForm
                definition={livePreview}
                value={{ ...initialCustomData(livePreview), ...previewValue }}
                onChange={setPreviewValue}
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
        </Col>
      </Row>
    </div>
  );
}
