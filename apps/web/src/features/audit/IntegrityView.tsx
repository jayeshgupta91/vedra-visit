/**
 * @file features/audit/IntegrityView.tsx
 * @module web/features/audit
 *
 * The Integrity screen (SYSTEM_DESIGN §11.3, §11.7): is the tamper-evident audit log intact?
 * It shows the result of the LAST verification (`GET /audit/integrity`: OK or BROKEN, how far the
 * chain was checked, when, and the chain hash an auditor can print as proof held outside the
 * system) and one large "Verify now" button (`POST /audit/integrity/verify`).
 *
 * The server allows three verifications per organisation per minute, because each one re-reads the
 * whole chain. A 429 RATE_LIMITED is explained in plain words with a countdown (from
 * `details.retryAfterSeconds`, 60 s when absent) and the button waits instead of letting the
 * person hammer it. OK and BROKEN are shown with an icon AND words, never colour alone, and BROKEN
 * tells the person what to do next. Viewing is audited by the server; verifying records
 * `SYSTEM.AUDIT_CHAIN_VERIFIED`.
 * Governing permission: audit.view (routes `/admin/integrity` and `/auditor/integrity`).
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Flex, Skeleton, Typography } from 'antd';
import { CheckCircleFilled, CloseCircleFilled, SafetyOutlined } from '@ant-design/icons';
import type { AuditIntegrity } from '@entrygate/shared';
import { errorLabelKey, retryAfterSeconds } from '@/api/errors';
import { useIntegrityStatus, useVerifyIntegrity } from '@/api/visits';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';

/** Big OK / BROKEN banner of one checkpoint. */
function ResultBanner({ checkpoint }: { checkpoint: AuditIntegrity }) {
  const t = useLabels();
  const ok = checkpoint.status === 'OK';
  return (
    <Alert
      type={ok ? 'success' : 'error'}
      showIcon
      icon={ok ? <CheckCircleFilled /> : <CloseCircleFilled />}
      title={
        <strong style={{ fontSize: 18 }}>
          {ok ? t('integrity.state.ok') : t('integrity.state.broken')}
        </strong>
      }
      description={
        ok
          ? t('integrity.state.ok.text', { seq: checkpoint.uptoSeq })
          : t('integrity.state.broken.text', { seq: checkpoint.brokenAtSeq ?? '?' })
      }
    />
  );
}

/** The Integrity screen body. */
export function IntegrityView() {
  const t = useLabels();
  const status = useIntegrityStatus();
  const verify = useVerifyIntegrity();
  /** When the verify button may be used again after a 429 (ms since epoch). */
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Tick once a second only while a rate-limit countdown runs.
  useEffect(() => {
    if (retryAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  const waitSeconds = retryAt === null ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1000));
  const waiting = waitSeconds > 0;

  const runVerify = () => {
    verify.mutate(undefined, {
      onSuccess: () => setRetryAt(null),
      onError: (error) => {
        const seconds = retryAfterSeconds(error);
        if (seconds !== null) {
          setNow(Date.now());
          setRetryAt(Date.now() + seconds * 1000);
        }
      },
    });
  };

  const rateLimited = retryAfterSeconds(verify.error) !== null;
  const checkpoint = status.data;
  const verifyButton = (
    <Button
      type="primary"
      size="large"
      icon={<SafetyOutlined />}
      loading={verify.isPending}
      disabled={waiting}
      onClick={runVerify}
    >
      {waiting ? t('integrity.verify.wait', { seconds: waitSeconds }) : t('integrity.verify')}
    </Button>
  );

  return (
    <div style={{ maxWidth: 900 }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('integrity.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('integrity.intro')}</Typography.Paragraph>

      {rateLimited && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('integrity.rateLimited.title')}
          description={
            waiting
              ? t('integrity.rateLimited.wait', { seconds: waitSeconds })
              : t('integrity.rateLimited.ready')
          }
        />
      )}
      {verify.isError && !rateLimited && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          title={t(errorLabelKey(verify.error))}
        />
      )}

      {status.isLoading ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : status.isError ? (
        <ErrorState
          error={status.error}
          retrying={status.isFetching}
          onRetry={() => void status.refetch()}
        />
      ) : !checkpoint ? (
        <Card>
          <EmptyState
            title={t('integrity.never')}
            description={t('integrity.never.hint')}
            action={{
              label: verify.isPending ? t('integrity.verifying') : t('integrity.verify'),
              icon: <SafetyOutlined />,
              onClick: runVerify,
            }}
          />
        </Card>
      ) : (
        <Flex vertical gap={16}>
          <ResultBanner checkpoint={checkpoint} />
          <Card title={t('integrity.last')}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label={t('integrity.checkedAt')}>
                {formatDateTime(checkpoint.verifiedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('integrity.upto')}>
                {checkpoint.uptoSeq}
              </Descriptions.Item>
              {checkpoint.brokenAtSeq && (
                <Descriptions.Item label={t('integrity.brokenAt')}>
                  {checkpoint.brokenAtSeq}
                </Descriptions.Item>
              )}
              {checkpoint.hash && (
                <Descriptions.Item label={t('audit.integrity.hash')}>
                  <Typography.Text code copyable style={{ wordBreak: 'break-all' }}>
                    {checkpoint.hash}
                  </Typography.Text>
                </Descriptions.Item>
              )}
            </Descriptions>
            <Typography.Paragraph type="secondary" style={{ margin: '12px 0 0' }}>
              {t('integrity.hash.help')}
            </Typography.Paragraph>
          </Card>
          <Flex>{verifyButton}</Flex>
          <Typography.Text type="secondary">{t('integrity.limit')}</Typography.Text>
        </Flex>
      )}
    </div>
  );
}
