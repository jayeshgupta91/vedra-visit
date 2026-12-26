/**
 * @file features/studio/LookupsTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Lookup lists" tab (SYSTEM_DESIGN §5.8): the pick-lists the screens use, such as
 * the visit purposes the guard chooses from (list PURPOSE), departments and ID types. The admin
 * can add a list, rename it, switch it off, and add / rename / reorder / switch off its items.
 * Codes are permanent (visits keep them), so only the label, order, active flag and meta change.
 * System lists (PURPOSE ...) cannot be removed or have their code changed. Items are never
 * deleted: an item that is switched off disappears from the guard's picker but old visits keep it.
 * Governing permission: config.manage (route). Data: `/admin/lookups*`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Skeleton,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { LookupItem } from '@entrygate/shared';
import {
  useCreateLookupItem,
  useCreateLookupList,
  useLookupList,
  useLookupLists,
  useUpdateLookupItem,
  useUpdateLookupList,
} from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import { useFormInProgress } from '@/pwa/busy';

/** One editable item row. Remount (key) when the server copy changes. */
function ItemRow({
  listId,
  item,
  onSaved,
}: {
  listId: string;
  item: LookupItem;
  onSaved: () => void;
}) {
  const t = useLabels();
  const update = useUpdateLookupItem();
  const [label, setLabel] = useState(item.label);
  const [sortOrder, setSortOrder] = useState(item.sortOrder);
  const [active, setActive] = useState(item.isActive);
  const dirty = label !== item.label || sortOrder !== item.sortOrder || active !== item.isActive;
  useFormInProgress(dirty);
  return (
    <div style={{ padding: '10px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}>
      <Flex gap={8} wrap align="center">
        <Tag style={{ minWidth: 90, textAlign: 'center' }}>{item.code}</Tag>
        <Input
          style={{ flex: '2 1 200px' }}
          size="large"
          maxLength={120}
          value={label}
          aria-label={`${t('studio.lookups.label')}: ${item.code}`}
          onChange={(e) => setLabel(e.target.value)}
        />
        <InputNumber
          style={{ width: 96 }}
          size="large"
          min={0}
          max={100000}
          value={sortOrder}
          aria-label={`${t('studio.lookups.order')}: ${item.code}`}
          onChange={(n) => setSortOrder(n ?? 0)}
        />
        <Switch
          checked={active}
          aria-label={`${t('studio.flows.active')}: ${item.code}`}
          checkedChildren={t('studio.flows.active')}
          unCheckedChildren={t('config.inactive')}
          onChange={setActive}
        />
        <Button
          type="primary"
          disabled={!dirty || !label.trim()}
          loading={update.isPending}
          onClick={() =>
            update.mutate(
              {
                id: listId,
                itemId: item.id,
                body: {
                  label: label.trim(),
                  sortOrder,
                  isActive: active,
                  meta: item.meta as never,
                },
              },
              { onSuccess: onSaved },
            )
          }
        >
          {t('studio.save')}
        </Button>
      </Flex>
      {update.isError && (
        <Alert
          style={{ marginTop: 6 }}
          type="error"
          showIcon
          title={t(errorLabelKey(update.error))}
        />
      )}
    </div>
  );
}

/** Items of the selected list with the add-item form. */
function ListEditor({ id }: { id: string }) {
  const t = useLabels();
  const query = useLookupList(id);
  const createItem = useCreateLookupItem();
  const updateList = useUpdateLookupList();
  const [messageApi, holder] = message.useMessage();
  const [form] = Form.useForm<{ code: string; label: string }>();
  const newCode = Form.useWatch('code', form);
  const newLabel = Form.useWatch('label', form);
  useFormInProgress(!!newCode || !!newLabel);
  const list = query.data;

  if (query.isError && !list)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!list) return <Skeleton active />;
  const items = [...(list.items ?? [])].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label),
  );
  return (
    <Card
      title={
        <Flex gap={8} align="center" wrap>
          {list.name} <Tag>{list.code}</Tag>
          {list.isSystem && <Tag color="blue">{t('studio.lookups.system')}</Tag>}
        </Flex>
      }
      extra={
        <Flex gap={6} align="center">
          <Switch
            checked={list.isActive}
            loading={updateList.isPending}
            aria-label={t('studio.flows.active')}
            onChange={(isActive) =>
              updateList.mutate({
                id: list.id,
                body: { name: list.name, description: list.description, isActive },
              })
            }
          />
          <span>{t('studio.flows.active')}</span>
        </Flex>
      }
    >
      {holder}
      {list.description && (
        <Typography.Paragraph type="secondary">{list.description}</Typography.Paragraph>
      )}
      {items.length === 0 && (
        <Typography.Text type="secondary">{t('studio.lookups.noItems')}</Typography.Text>
      )}
      {items.map((item) => (
        <ItemRow
          key={`${item.id}-${item.label}-${item.sortOrder}-${item.isActive}`}
          listId={list.id}
          item={item}
          onSaved={() => void messageApi.success(t('studio.settings.saved', { name: item.code }))}
        />
      ))}
      <Form
        form={form}
        layout="inline"
        style={{ marginTop: 16, rowGap: 8 }}
        onFinish={(v) =>
          createItem.mutate(
            {
              id: list.id,
              body: { code: v.code, label: v.label.trim(), sortOrder: items.length * 10, meta: {} },
            },
            { onSuccess: () => form.resetFields() },
          )
        }
      >
        <Form.Item
          name="code"
          rules={[{ required: true, pattern: /^[A-Za-z0-9][A-Za-z0-9_]{0,59}$/ }]}
        >
          <Input
            size="large"
            placeholder={t('studio.lookups.code')}
            aria-label={t('studio.lookups.code')}
            maxLength={60}
          />
        </Form.Item>
        <Form.Item name="label" rules={[{ required: true, whitespace: true }]}>
          <Input
            size="large"
            placeholder={t('studio.lookups.label')}
            aria-label={t('studio.lookups.label')}
            maxLength={120}
          />
        </Form.Item>
        <Button
          size="large"
          htmlType="submit"
          icon={<PlusOutlined />}
          loading={createItem.isPending}
        >
          {t('studio.lookups.addItem')}
        </Button>
      </Form>
      {createItem.isError && (
        <Alert
          style={{ marginTop: 8 }}
          type="error"
          showIcon
          title={t(errorLabelKey(createItem.error))}
        />
      )}
    </Card>
  );
}

/** The lookups tab. */
export default function LookupsTab() {
  const t = useLabels();
  const lists = useLookupLists();
  const create = useCreateLookupList();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm<{ code: string; name: string }>();
  const newCode = Form.useWatch('code', form);
  const newName = Form.useWatch('name', form);
  useFormInProgress(creating && (!!newCode || !!newName));
  const items = lists.data ?? [];
  const activeId = selectedId ?? items[0]?.id ?? null;

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('studio.lookups.intro')}</Typography.Paragraph>
      {lists.isError && (
        <ErrorState
          error={lists.error}
          retrying={lists.isFetching}
          onRetry={() => void lists.refetch()}
        />
      )}
      {lists.isLoading && <Skeleton active paragraph={{ rows: 5 }} />}
      {lists.data && (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={7}>
            <Flex vertical gap={8}>
              {items.map((l) => (
                <Card
                  key={l.id}
                  size="small"
                  hoverable
                  role="button"
                  tabIndex={0}
                  aria-pressed={l.id === activeId}
                  onClick={() => setSelectedId(l.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(l.id);
                  }}
                  style={{ outline: l.id === activeId ? '2px solid #1d4ed8' : undefined }}
                >
                  <Flex justify="space-between" align="center">
                    <strong>{l.name}</strong>
                    <Tag>{l.itemCount}</Tag>
                  </Flex>
                  <Tag>{l.code}</Tag>
                  {!l.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
                </Card>
              ))}
              <Button size="large" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
                {t('studio.lookups.newList')}
              </Button>
            </Flex>
          </Col>
          <Col xs={24} lg={17}>
            {activeId ? (
              <ListEditor key={activeId} id={activeId} />
            ) : (
              <EmptyState title={t('studio.lookups.empty')} />
            )}
          </Col>
        </Row>
      )}
      <Modal
        open={creating}
        title={t('studio.lookups.newList')}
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
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(v) =>
            create.mutate(
              { code: v.code, name: v.name.trim(), description: null },
              {
                onSuccess: (list) => {
                  setCreating(false);
                  form.resetFields();
                  setSelectedId(list.id);
                },
              },
            )
          }
        >
          <Form.Item
            name="name"
            label={t('studio.lookups.listName')}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input size="large" maxLength={80} />
          </Form.Item>
          <Form.Item
            name="code"
            label={t('studio.lookups.code')}
            extra={t('studio.lookups.codeHint')}
            rules={[{ required: true, pattern: /^[A-Za-z][A-Za-z0-9_]{1,39}$/ }]}
          >
            <Input size="large" maxLength={40} />
          </Form.Item>
        </Form>
        {create.isError && <Alert type="error" showIcon title={t(errorLabelKey(create.error))} />}
      </Modal>
    </div>
  );
}
