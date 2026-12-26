/**
 * @file features/studio/HistoryTab.tsx
 * @module web/features/studio
 *
 * Config Studio "History" tab: who changed which configuration, when and why (`config_history`,
 * newest first, "Load more"). Each row expands to a before / after comparison of the changed
 * values (secrets show as "encrypted"). Rows the server marks `canRollback` offer "Go back to
 * this", which asks for a reason of at least 5 characters (audit rule) and calls
 * `POST /admin/config/rollback`; the result is a new history row, never a deletion.
 * Governing permission: config.manage (route). Data: `GET /admin/config/history`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  Modal,
  Select,
  Skeleton,
  Tag,
  Typography,
  message,
} from 'antd';
import { RollbackOutlined } from '@ant-design/icons';
import {
  CONFIG_HISTORY_ENTITIES,
  type ConfigHistoryEntity,
  type ConfigHistoryItem,
} from '@entrygate/shared';
import { useConfigHistory, useRollback } from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { formatDateTime } from '@/lib/format';
import { diffValues, displayJson } from './studioModel';
import { useFormInProgress } from '@/pwa/busy';

/** Minimum length of a rollback reason (matches the server and the database CHECK). */
const REASON_MIN = 5;

/** Before / after table of one history row. */
function DiffView({ item }: { item: ConfigHistoryItem }) {
  const t = useLabels();
  const rows = diffValues(item.before, item.after);
  if (rows.length === 0) {
    return <Typography.Text type="secondary">{t('studio.history.noDiff')}</Typography.Text>;
  }
  return (
    <div role="table" aria-label={t('studio.history.diff')} style={{ fontSize: 13 }}>
      {rows.map((r) => (
        <Flex key={r.path || 'value'} gap={12} wrap style={{ padding: '4px 0' }} role="row">
          <code style={{ flex: '0 0 160px', overflowWrap: 'anywhere' }}>
            {r.path || t('studio.history.value')}
          </code>
          <span style={{ flex: '1 1 160px', color: '#cf1322', overflowWrap: 'anywhere' }}>
            {r.before === undefined ? '-' : displayJson(r.before)}
          </span>
          <span style={{ flex: '1 1 160px', color: '#389e0d', overflowWrap: 'anywhere' }}>
            {r.after === undefined ? '-' : displayJson(r.after)}
          </span>
        </Flex>
      ))}
    </div>
  );
}

/** The history tab. */
export default function HistoryTab() {
  const t = useLabels();
  const [entity, setEntity] = useState<ConfigHistoryEntity | undefined>();
  const [key, setKey] = useState('');
  const query = useConfigHistory({
    ...(entity ? { entity } : {}),
    ...(key.trim() ? { key: key.trim() } : {}),
  });
  const rollback = useRollback();
  const [target, setTarget] = useState<ConfigHistoryItem | null>(null);
  const [reason, setReason] = useState('');
  useFormInProgress(target !== null && reason !== '');
  const [messageApi, holder] = message.useMessage();
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];

  const confirm = () => {
    if (!target || reason.trim().length < REASON_MIN) return;
    rollback.mutate(
      { historyId: target.id, reason: reason.trim() },
      {
        onSuccess: () => {
          void messageApi.success(t('studio.history.rolledBack'));
          setTarget(null);
          setReason('');
        },
      },
    );
  };

  return (
    <div>
      {holder}
      <Typography.Paragraph type="secondary">{t('studio.history.intro')}</Typography.Paragraph>
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <Select
          allowClear
          size="large"
          style={{ minWidth: 220 }}
          placeholder={t('studio.history.entity')}
          aria-label={t('studio.history.entity')}
          value={entity}
          onChange={(v) => setEntity(v)}
          options={CONFIG_HISTORY_ENTITIES.map((e) => ({
            value: e,
            label: t(`studio.entity.${e}` as LabelKey),
          }))}
        />
        <Input
          allowClear
          size="large"
          style={{ maxWidth: 260 }}
          placeholder={t('studio.history.key')}
          aria-label={t('studio.history.key')}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </Flex>
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 6 }} />}
      {query.data && items.length === 0 && (
        <EmptyState title={t('studio.history.empty')} description={t('studio.history.emptyHint')} />
      )}
      <Flex vertical gap={8}>
        {items.map((item) => (
          <Collapse
            key={item.id}
            size="small"
            items={[
              {
                key: item.id,
                label: (
                  <Flex gap={8} wrap align="center">
                    <Tag color={item.action === 'ROLLED_BACK' ? 'purple' : 'blue'}>
                      {t(`studio.action.${item.action}` as LabelKey)}
                    </Tag>
                    <strong>
                      {item.configKey ?? t(`studio.entity.${item.entity}` as LabelKey)}
                    </strong>
                    {item.scopeType && <Tag>{t(`studio.scope.${item.scopeType}` as LabelKey)}</Tag>}
                    <Typography.Text type="secondary">
                      {formatDateTime(item.at)}
                      {item.changedByName ? ` - ${item.changedByName}` : ''}
                    </Typography.Text>
                  </Flex>
                ),
                children: (
                  <Flex vertical gap={8}>
                    {item.reason && (
                      <Typography.Text>
                        {t('studio.history.reason')}: {item.reason}
                      </Typography.Text>
                    )}
                    <DiffView item={item} />
                    {item.canRollback && (
                      <div>
                        <Button icon={<RollbackOutlined />} onClick={() => setTarget(item)}>
                          {t('studio.history.rollback')}
                        </Button>
                      </div>
                    )}
                  </Flex>
                ),
              },
            ]}
          />
        ))}
      </Flex>
      {query.hasNextPage && (
        <Button
          size="large"
          style={{ marginTop: 16 }}
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t('common.showMore')}
        </Button>
      )}
      <Modal
        open={target !== null}
        title={t('studio.history.rollbackTitle')}
        okText={t('studio.history.rollback')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: reason.trim().length < REASON_MIN, loading: rollback.isPending }}
        onOk={confirm}
        onCancel={() => {
          setTarget(null);
          setReason('');
          rollback.reset();
        }}
        destroyOnHidden
      >
        <Typography.Paragraph>{t('studio.history.rollbackText')}</Typography.Paragraph>
        <Input.TextArea
          rows={3}
          maxLength={300}
          value={reason}
          placeholder={t('studio.history.reasonHint', { min: REASON_MIN })}
          aria-label={t('studio.history.reason')}
          onChange={(e) => setReason(e.target.value)}
        />
        {rollback.isError && (
          <Alert
            style={{ marginTop: 8 }}
            type="error"
            showIcon
            title={t(errorLabelKey(rollback.error))}
          />
        )}
      </Modal>
    </div>
  );
}
