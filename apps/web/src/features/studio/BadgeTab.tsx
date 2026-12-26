/**
 * @file features/studio/BadgeTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Badge designer" tab (SYSTEM_DESIGN §5.7): design what the printed badge shows.
 * Pick or create a template, choose paper (thermal 58 / 80 mm, A6, A4) and copies, add / reorder /
 * remove blocks (type band, logo, photo, name, company, host, badge number, valid until, QR,
 * organisation, free text) with a size, set colours, and watch a live preview (the real pass, ADR-066) with a sample
 * visitor and a badge number made by the tenant's `badge.numberFormat` (changed on the Settings
 * tab). Saving a template makes a new version; one template is the default; a template that is
 * switched off is not offered. Unsaved edits stay when the list is refetched, and block the
 * automatic app reload. Governing permission: config.manage (route).
 * Data: `/admin/badge-templates*`.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Input,
  InputNumber,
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
  DeleteOutlined,
  PlusOutlined,
  StarOutlined,
} from '@ant-design/icons';
import {
  BADGE_BLOCK_TYPES,
  BADGE_PAPER_SIZES,
  DEFAULT_BADGE_DEFINITION,
  DEFAULT_BADGE_NUMBER_FORMAT,
  type BadgeBlockType,
  type BadgeTemplate,
  type BadgeTemplateUpsert,
} from '@entrygate/shared';
import {
  useBadgeTemplates,
  useMakeBadgeDefault,
  useSaveBadgeTemplate,
  useSetBadgeStatus,
} from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { useAdminVisitorTypes } from '@/api/visits';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useSnapshot } from '@/config/snapshotStore';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { useFormInProgress } from '@/pwa/busy';
import {
  addBlock,
  moveBlock,
  removeBlock,
  sameBadge,
  updateBlock,
  validateBadge,
} from './badgeModel';
import { BadgePreview } from './BadgePreview';

/** The editable part of a template; a new one starts from the built-in layout. */
function bodyOf(template: BadgeTemplate | null): BadgeTemplateUpsert {
  return template
    ? {
        name: template.name,
        paper: template.paper,
        copies: template.copies,
        definition: template.definition,
      }
    : { name: '', paper: 'THERMAL_80', copies: 1, definition: DEFAULT_BADGE_DEFINITION };
}

/** Editor of one template (or a new one when `template` is null). Remount (key) per template. */
function BadgeEditor({
  template,
  numberFormat,
  formKeys,
  onSaved,
}: {
  template: BadgeTemplate | null;
  numberFormat: string;
  /** Field keys of all visitor type forms; undefined while they are not known. */
  formKeys: ReadonlySet<string> | undefined;
  onSaved: (t: BadgeTemplate) => void;
}) {
  const t = useLabels();
  // The version the edits started from. A newer one from the server is taken over only while
  // nothing is unsaved: a refetch must not wipe what the admin is designing.
  const [base, setBase] = useState(() => ({
    version: template?.version ?? 0,
    body: bodyOf(template),
  }));
  const [body, setBody] = useState<BadgeTemplateUpsert>(base.body);
  /** Restarts the editor from a version of the template. */
  const load = (from: BadgeTemplate) => {
    const next = bodyOf(from);
    setBase({ version: from.version, body: next });
    setBody(next);
  };
  const save = useSaveBadgeTemplate();
  const makeDefault = useMakeBadgeDefault();
  const status = useSetBadgeStatus();
  const validation = useMemo(() => validateBadge(body), [body]);
  const dirty = !sameBadge(body, base.body);
  if (template && template.version > base.version && !dirty) load(template);
  useFormInProgress(dirty);
  const blocks = body.definition.blocks;
  const patchBlocks = (next: typeof blocks) =>
    setBody((b) => ({ ...b, definition: { ...b.definition, blocks: next } }));
  const setColor = (k: 'background' | 'text' | 'accent', v: string) =>
    setBody((b) => ({
      ...b,
      definition: { ...b.definition, colors: { ...b.definition.colors, [k]: v } },
    }));
  const error = save.error ?? makeDefault.error ?? status.error;

  return (
    <div>
      <Flex gap={8} wrap align="center" style={{ marginBottom: 12 }}>
        {template && <Tag color="blue">{t('builder.version', { version: template.version })}</Tag>}
        {template?.isDefault && <Tag color="green">{t('studio.badge.default')}</Tag>}
        {template && !template.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
        {dirty && <Tag color="gold">{t('builder.unsaved')}</Tag>}
      </Flex>
      {/* The usual reason why "my design does not print". */}
      {template && !template.isDefault && (
        <Alert
          style={{ marginBottom: 12 }}
          type="info"
          showIcon
          title={t('studio.badge.notDefault')}
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Flex vertical gap={12}>
            <Flex gap={8} wrap>
              <Input
                style={{ flex: '2 1 200px' }}
                size="large"
                maxLength={80}
                value={body.name}
                placeholder={t('studio.badge.name')}
                aria-label={t('studio.badge.name')}
                onChange={(e) => setBody((b) => ({ ...b, name: e.target.value }))}
              />
              <Select
                style={{ flex: '1 1 160px' }}
                size="large"
                value={body.paper}
                aria-label={t('studio.badge.paper')}
                options={BADGE_PAPER_SIZES.map((p) => ({
                  value: p,
                  label: t(`studio.paper.${p}` as LabelKey),
                }))}
                onChange={(paper) => setBody((b) => ({ ...b, paper }))}
              />
              <InputNumber
                size="large"
                min={1}
                max={5}
                value={body.copies}
                prefix={t('studio.badge.copies')}
                aria-label={t('studio.badge.copies')}
                onChange={(n) => setBody((b) => ({ ...b, copies: n ?? 1 }))}
              />
            </Flex>
            {blocks.map((block, i) => (
              <Card key={i} size="small" styles={{ body: { padding: 10 } }}>
                <Flex gap={8} wrap align="center">
                  <Select
                    style={{ flex: '1 1 170px' }}
                    value={block.type}
                    aria-label={t('studio.badge.blockType')}
                    options={BADGE_BLOCK_TYPES.map((b) => ({
                      value: b,
                      label: t(`studio.block.${b}` as LabelKey),
                    }))}
                    onChange={(type: BadgeBlockType) =>
                      patchBlocks(
                        updateBlock(blocks, i, {
                          type,
                          ...(type === 'TEXT' ? { text: block.text ?? 'Text' } : {}),
                        }),
                      )
                    }
                  />
                  {block.type === 'TEXT' && (
                    <Input
                      style={{ flex: '2 1 160px' }}
                      maxLength={120}
                      value={block.text ?? ''}
                      aria-label={t('studio.badge.text')}
                      onChange={(e) =>
                        patchBlocks(updateBlock(blocks, i, { text: e.target.value }))
                      }
                    />
                  )}
                  {block.type === 'COMPANY' &&
                    formKeys &&
                    !formKeys.has(block.field ?? 'company') && (
                      // The preview shows a sample value for any key, so a typo only shows here.
                      <Typography.Text type="warning" role="status" style={{ flex: '1 1 100%' }}>
                        {t('studio.badge.field.unknown')}
                      </Typography.Text>
                    )}
                  {block.type === 'COMPANY' && (
                    <Input
                      style={{ flex: '1 1 140px' }}
                      maxLength={40}
                      value={block.field ?? ''}
                      placeholder={t('studio.badge.field')}
                      aria-label={t('studio.badge.field')}
                      onChange={(e) =>
                        patchBlocks(updateBlock(blocks, i, { field: e.target.value }))
                      }
                    />
                  )}
                  <Select
                    style={{ width: 80 }}
                    value={block.size ?? 'M'}
                    aria-label={t('studio.badge.size')}
                    options={(['S', 'M', 'L'] as const).map((s) => ({ value: s, label: s }))}
                    onChange={(size) => patchBlocks(updateBlock(blocks, i, { size }))}
                  />
                  <Button
                    aria-label={t('builder.up')}
                    icon={<ArrowUpOutlined />}
                    disabled={i === 0}
                    onClick={() => patchBlocks(moveBlock(blocks, i, -1))}
                  />
                  <Button
                    aria-label={t('builder.down')}
                    icon={<ArrowDownOutlined />}
                    disabled={i === blocks.length - 1}
                    onClick={() => patchBlocks(moveBlock(blocks, i, 1))}
                  />
                  <Button
                    danger
                    aria-label={t('builder.remove')}
                    icon={<DeleteOutlined />}
                    onClick={() => patchBlocks(removeBlock(blocks, i))}
                  />
                </Flex>
              </Card>
            ))}
            <Select
              size="large"
              style={{ maxWidth: 280 }}
              value={null}
              suffix={<PlusOutlined />}
              placeholder={t('studio.badge.addBlock')}
              aria-label={t('studio.badge.addBlock')}
              options={BADGE_BLOCK_TYPES.map((b) => ({
                value: b,
                label: t(`studio.block.${b}` as LabelKey),
              }))}
              onChange={(type: unknown) => patchBlocks(addBlock(blocks, type as BadgeBlockType))}
            />
            <Flex gap={16} wrap align="center">
              {(['background', 'text', 'accent'] as const).map((k) => (
                <Flex key={k} gap={6} align="center">
                  <Input
                    type="color"
                    style={{ width: 56, height: 36, padding: 2 }}
                    aria-label={t(`studio.badge.color.${k}` as LabelKey)}
                    value={
                      body.definition.colors?.[k] ??
                      (k === 'background' ? '#ffffff' : k === 'text' ? '#111827' : '#1d4ed8')
                    }
                    onChange={(e) => setColor(k, e.target.value)}
                  />
                  <span>
                    {/* Unset, the band prints in the visitor type's colour, not the one shown. */}
                    {k === 'accent' && !body.definition.colors?.accent
                      ? t('studio.badge.color.accentAuto')
                      : t(`studio.badge.color.${k}` as LabelKey)}
                  </span>
                </Flex>
              ))}
            </Flex>
          </Flex>
        </Col>
        <Col xs={24} xl={10}>
          <Card title={t('builder.preview')} style={{ position: 'sticky', top: 16 }}>
            <BadgePreview
              paper={body.paper}
              definition={body.definition}
              numberFormat={numberFormat}
            />
            <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
              {t('studio.badge.numberHint')} <code>{numberFormat}</code>
            </Typography.Paragraph>
          </Card>
        </Col>
      </Row>
      {!validation.ok && dirty && (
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
          loading={save.isPending}
          disabled={!validation.ok || !dirty}
          onClick={() =>
            validation.ok &&
            save.mutate(
              { ...(template ? { id: template.id } : {}), body: validation.body },
              {
                onSuccess: (saved) => {
                  load(saved);
                  onSaved(saved);
                },
              },
            )
          }
        >
          {t('studio.save')}
        </Button>
        {template && !template.isDefault && (
          <Button
            size="large"
            icon={<StarOutlined />}
            loading={makeDefault.isPending}
            onClick={() => makeDefault.mutate(template.id)}
          >
            {t('studio.badge.makeDefault')}
          </Button>
        )}
        {template && !template.isDefault && (
          <Flex gap={6} align="center">
            <Switch
              checked={template.isActive}
              loading={status.isPending}
              aria-label={t('studio.flows.active')}
              onChange={(isActive) => status.mutate({ id: template.id, isActive })}
            />
            <span>{t('studio.flows.active')}</span>
          </Flex>
        )}
      </Flex>
    </div>
  );
}

/** The badge designer tab. */
export default function BadgeTab() {
  const t = useLabels();
  const query = useBadgeTemplates();
  const snapshot = useSnapshot();
  const rawFormat = snapshot?.values['badge.numberFormat'];
  const numberFormat = typeof rawFormat === 'string' ? rawFormat : DEFAULT_BADGE_NUMBER_FORMAT;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Here, not in the editor, so that the "Saved" message outlives a change of editor.
  const [messageApi, holder] = message.useMessage();
  const types = useAdminVisitorTypes();
  const formKeys = useMemo(
    () =>
      types.data && new Set(types.data.flatMap((x) => x.form.definition.fields.map((f) => f.key))),
    [types.data],
  );
  const items = query.data ?? [];
  // Keep showing the template first shown: a re-ordered list must not swap it under the admin.
  if (selectedId === null && items[0]) setSelectedId(items[0].id);
  const current =
    selectedId === 'new'
      ? null
      : (items.find((x) => x.id === selectedId) ?? (selectedId === null ? items[0] : undefined));

  return (
    <div>
      {holder}
      <Typography.Paragraph type="secondary">{t('studio.badge.intro')}</Typography.Paragraph>
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 6 }} />}
      {query.data && (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={6}>
            <Flex vertical gap={8}>
              {items.map((x) => (
                <Card
                  key={x.id}
                  size="small"
                  hoverable
                  role="button"
                  tabIndex={0}
                  aria-pressed={current?.id === x.id}
                  onClick={() => setSelectedId(x.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(x.id);
                  }}
                  style={{ outline: current?.id === x.id ? '2px solid #1d4ed8' : undefined }}
                >
                  <Flex justify="space-between" align="center">
                    <strong>{x.name}</strong>
                    <Tag>{`v${x.version}`}</Tag>
                  </Flex>
                  {x.isDefault && <Tag color="green">{t('studio.badge.default')}</Tag>}
                  {!x.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
                </Card>
              ))}
              <Button size="large" icon={<PlusOutlined />} onClick={() => setSelectedId('new')}>
                {t('studio.badge.new')}
              </Button>
            </Flex>
          </Col>
          <Col xs={24} lg={18}>
            {current !== undefined || selectedId === 'new' ? (
              <Card>
                <BadgeEditor
                  key={current?.id ?? 'new'}
                  template={current ?? null}
                  numberFormat={numberFormat}
                  formKeys={formKeys}
                  onSaved={(saved) => {
                    void messageApi.success(t('studio.badge.saved', { version: saved.version }));
                    setSelectedId(saved.id);
                  }}
                />
              </Card>
            ) : (
              <EmptyState
                title={t('studio.badge.empty')}
                action={{
                  label: t('studio.badge.new'),
                  icon: <PlusOutlined />,
                  onClick: () => setSelectedId('new'),
                }}
              />
            )}
          </Col>
        </Row>
      )}
    </div>
  );
}
