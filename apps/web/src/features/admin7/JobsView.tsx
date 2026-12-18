/**
 * @file features/admin7/JobsView.tsx
 * @module web/features/admin7
 *
 * The background jobs screen (SYSTEM_DESIGN §6.5, §11.4; ADR-034): is the scheduler running and how
 * often it looks for work, a card per job an admin may start now ("Run now": overstay scan, audit
 * verification, retention purge, visit anonymisation, audit archive; each asks first and the two
 * that remove personal data say so), and the recent tasks with type / status filters, when they
 * run, attempts, the last error and a short counts-only result. Refreshes every 15 s. A started
 * job is only QUEUED (HTTP 202): it starts within a few seconds, so the message says that.
 * Governing permission: config.manage or audit.view (route and API); both may run jobs.
 * Data: `GET /admin/jobs`, `POST /admin/jobs/:type/run`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Popconfirm,
  Row,
  Select,
  Tag,
  Typography,
  message,
} from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import {
  MANUAL_JOB_TYPES,
  SCHEDULED_TASK_STATUSES,
  SCHEDULED_TASK_TYPES,
  type ScheduledTaskItem,
} from '@entrygate/shared';
import { useJobs, useRunJob } from '@/api/admin7';
import { errorLabelKey } from '@/api/errors';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { formatDateTime } from '@/lib/format';

/** Jobs that remove or anonymise personal data: the confirmation says so. */
const DATA_REMOVING = new Set<string>(['RETENTION_PURGE', 'VISIT_ANONYMISE']);

/** Tag colour per status (the text always says it too). */
const STATUS_COLOR: Record<string, string> = {
  PENDING: 'default',
  RUNNING: 'processing',
  DONE: 'green',
  FAILED: 'red',
  CANCELLED: 'default',
};

/** `{ purged: 12, kept: 3 }` as "purged 12 · kept 3" (counts only; the API never sends names). */
function resultText(result: ScheduledTaskItem['result']): string {
  if (!result) return '';
  return Object.entries(result)
    .filter(([, v]) => typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean')
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(' · ');
}

/** The jobs screen. */
export function JobsView() {
  const t = useLabels();
  const [type, setType] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  const query = useJobs({ ...(type ? { type } : {}), ...(status ? { status } : {}) });
  const run = useRunJob();
  const [runError, setRunError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();
  const scheduler = query.data?.scheduler;

  const start = (jobType: string) => {
    setRunError(null);
    run.mutate(jobType, {
      onSuccess: () => void messageApi.success(t('a7.jobs.queued')),
      onError: setRunError,
    });
  };

  const statusTag = (task: ScheduledTaskItem) => (
    <Tag color={STATUS_COLOR[task.status] ?? 'default'}>
      {t(`a7.jobs.status.${task.status}` as LabelKey)}
    </Tag>
  );

  return (
    <div style={{ maxWidth: 1300 }}>
      {holder}
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('a7.jobs.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('a7.jobs.intro')}</Typography.Paragraph>

      {scheduler && (
        <Alert
          style={{ marginBottom: 16 }}
          type={scheduler.running ? 'success' : 'warning'}
          showIcon
          title={
            scheduler.running
              ? t('a7.jobs.running', { n: scheduler.pollSeconds })
              : t('a7.jobs.notRunning')
          }
          description={scheduler.running ? undefined : t('a7.jobs.notRunningHelp')}
        />
      )}
      {runError !== null && (
        <Alert
          style={{ marginBottom: 16 }}
          type="error"
          showIcon
          closable
          title={t(errorLabelKey(runError))}
          onClose={() => setRunError(null)}
        />
      )}

      <Typography.Title level={4}>{t('a7.jobs.runTitle')}</Typography.Title>
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        {MANUAL_JOB_TYPES.map((jobType) => (
          <Col key={jobType} xs={24} md={12} xl={8}>
            <Card
              size="small"
              title={t(`a7.jobs.type.${jobType}` as LabelKey)}
              style={{ height: '100%' }}
            >
              <Flex vertical gap={8}>
                <Typography.Text type="secondary">
                  {t(`a7.jobs.type.${jobType}.help` as LabelKey)}
                </Typography.Text>
                <Popconfirm
                  title={t('a7.jobs.confirmRun', {
                    name: t(`a7.jobs.type.${jobType}` as LabelKey),
                  })}
                  description={DATA_REMOVING.has(jobType) ? t('a7.jobs.confirmData') : undefined}
                  okText={t('a7.jobs.runNow')}
                  cancelText={t('common.cancel')}
                  okButtonProps={{ danger: DATA_REMOVING.has(jobType) }}
                  onConfirm={() => start(jobType)}
                >
                  <Button
                    size="large"
                    icon={<PlayCircleOutlined />}
                    style={{ alignSelf: 'flex-start' }}
                    loading={run.isPending && run.variables === jobType}
                  >
                    {t('a7.jobs.runNow')}
                  </Button>
                </Popconfirm>
              </Flex>
            </Card>
          </Col>
        ))}
      </Row>

      <Typography.Title level={4}>{t('a7.jobs.recent')}</Typography.Title>
      <Flex gap={12} wrap className="eg-filters" style={{ marginBottom: 12 }}>
        <Select
          allowClear
          size="large"
          className="eg-full"
          style={{ width: 240 }}
          aria-label={t('a7.jobs.filterType')}
          placeholder={t('a7.jobs.filterType')}
          value={type}
          onChange={setType}
          options={SCHEDULED_TASK_TYPES.map((x) => ({
            value: x,
            label: t(`a7.jobs.type.${x}` as LabelKey),
          }))}
        />
        <Select
          allowClear
          size="large"
          className="eg-full"
          style={{ width: 200 }}
          aria-label={t('a7.jobs.filterStatus')}
          placeholder={t('a7.jobs.filterStatus')}
          value={status}
          onChange={setStatus}
          options={SCHEDULED_TASK_STATUSES.map((x) => ({
            value: x,
            label: t(`a7.jobs.status.${x}` as LabelKey),
          }))}
        />
      </Flex>
      <ResponsiveList<ScheduledTaskItem>
        rows={query.isLoading ? undefined : (query.data?.items ?? [])}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('a7.jobs.empty')}
        emptyHint={t('a7.jobs.emptyHint')}
        scrollX={980}
        pageSize={20}
        columns={[
          {
            title: t('a7.jobs.col.job'),
            render: (_, r) => t(`a7.jobs.type.${r.type}` as LabelKey),
          },
          { title: t('a7.col.status'), width: 130, render: (_, r) => statusTag(r) },
          { title: t('a7.jobs.col.runAt'), width: 180, render: (_, r) => formatDateTime(r.runAt) },
          {
            title: t('a7.jobs.col.attempts'),
            width: 100,
            render: (_, r) => `${r.attempts}/${r.maxAttempts}`,
          },
          {
            title: t('a7.jobs.col.result'),
            render: (_, r) =>
              r.lastError ? (
                <Typography.Text type="danger">{r.lastError}</Typography.Text>
              ) : (
                resultText(r.result)
              ),
          },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={4}>
            <Flex justify="space-between" align="center" gap={8}>
              <strong>{t(`a7.jobs.type.${r.type}` as LabelKey)}</strong>
              {statusTag(r)}
            </Flex>
            <Typography.Text type="secondary">
              {formatDateTime(r.runAt)} · {t('a7.jobs.col.attempts')} {r.attempts}/{r.maxAttempts}
            </Typography.Text>
            {r.lastError ? (
              <Typography.Text type="danger">{r.lastError}</Typography.Text>
            ) : (
              resultText(r.result) && <span>{resultText(r.result)}</span>
            )}
          </Flex>
        )}
      />
    </div>
  );
}
